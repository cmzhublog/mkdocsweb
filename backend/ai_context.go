package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
)

const maxAIContextBytes = 60000

type aiContextItem struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}
type aiContextSelection struct {
	Source string   `json:"source"`
	IDs    []string `json:"ids,omitempty"`
}
type aiContextSource struct {
	ID          string          `json:"id"`
	Label       string          `json:"label"`
	Description string          `json:"description"`
	Items       []aiContextItem `json:"items"`
}

// Each application module supplies its own user-scoped context adapter. A future
// MCP adapter can expose permitted resources here without changing the AI UI.
// Credentials and mutation/tool execution do not belong in these read adapters.
type aiContextProvider struct {
	ID, Label, Description string
	Available              func(*App, User) bool
	List                   func(context.Context, *App, User) ([]aiContextItem, error)
	Read                   func(context.Context, *App, User, []string) (string, error)
}
type aiContextResult struct {
	Text    string   `json:"text"`
	Sources []string `json:"sources"`
	Bytes   int      `json:"bytes"`
}

type aiWorkspace struct {
	Notes []struct {
		ID       string          `json:"id"`
		Title    string          `json:"title"`
		Content  string          `json:"content"`
		FolderID string          `json:"folderId"`
		Remote   json.RawMessage `json:"remote"`
	} `json:"notes"`
	Repositories []struct {
		ID     string `json:"id"`
		Owner  string `json:"owner"`
		Repo   string `json:"repo"`
		Branch string `json:"branch"`
	} `json:"repositories"`
}

func (a *App) aiWorkspace(userID string) (aiWorkspace, error) {
	var result aiWorkspace
	var document Document
	err := a.store.db.View(func(tx *recordTx) error { return a.store.get(tx, "workspaces", userID, &document) })
	if errors.Is(err, os.ErrNotExist) {
		return result, nil
	}
	if err != nil {
		return result, err
	}
	if len(document.Workspace) == 0 || string(document.Workspace) == "null" {
		return result, nil
	}
	err = json.Unmarshal(document.Workspace, &result)
	return result, err
}
func defaultAIContextProviders() []aiContextProvider {
	return append([]aiContextProvider{
		{ID: "application", Label: "应用概况", Description: "当前账号角色、已接入的应用功能与能力范围。", List: func(_ context.Context, _ *App, _ User) ([]aiContextItem, error) { return []aiContextItem{}, nil }, Read: func(_ context.Context, a *App, u User, ids []string) (string, error) {
			if len(ids) > 0 {
				return "", errors.New("应用概况不支持指定条目")
			}
			role := "普通用户"
			if u.Role == "admin" {
				role = "管理员"
			}
			text := "MkDocs Web 应用概况\n当前账号：" + u.Username + "\n角色：" + role + "\n当前功能：管理中心、mkdocsme Markdown 写作、GitHub 仓库管理、账号设置"
			if u.Role == "admin" {
				text += "、用户管理"
			}
			text += "。\nAI 当前可根据授权来源问答、生成操作文档和整理记录；生成内容由用户决定是否保存。当前未接入可执行操作的工具，不具备直接运行命令、触发 Jenkins 构建、修改账号或推送代码的能力。\n已注册的信息来源："
			for _, p := range a.aiContextProviders {
				if p.Available == nil || p.Available(a, u) {
					text += p.Label + "；"
				}
			}
			return text, nil
		}},
		{ID: "documents", Label: "我的文档", Description: "当前账号的文档正文；GitHub 尚未打开的文档仅提供标题，不自动下载。", List: func(_ context.Context, a *App, u User) ([]aiContextItem, error) {
			workspace, err := a.aiWorkspace(u.ID)
			if err != nil {
				return nil, err
			}
			items := []aiContextItem{}
			for _, n := range workspace.Notes {
				desc := "正文已保存"
				if len(n.Remote) > 0 && string(n.Remote) != "null" {
					desc = "正文尚未读取，仅提供标题"
				}
				items = append(items, aiContextItem{ID: n.ID, Label: n.Title, Description: desc})
			}
			return items, nil
		}, Read: func(_ context.Context, a *App, u User, ids []string) (string, error) {
			workspace, err := a.aiWorkspace(u.ID)
			if err != nil {
				return "", err
			}
			wanted := make(map[string]bool)
			for _, id := range ids {
				wanted[id] = true
			}
			var text strings.Builder
			for _, n := range workspace.Notes {
				if len(ids) > 0 && !wanted[n.ID] {
					continue
				}
				delete(wanted, n.ID)
				fmt.Fprintf(&text, "\n文档 [%s] %s\n", n.ID, n.Title)
				if len(n.Remote) > 0 && string(n.Remote) != "null" {
					text.WriteString("（正文尚未读取，不能据此推断文档内容。）\n")
				} else {
					text.WriteString(n.Content)
					text.WriteString("\n")
				}
				if text.Len() > maxAIContextBytes {
					return "", errors.New("文档内容过长，请减少选择的文档")
				}
			}
			if len(wanted) > 0 {
				return "", errors.New("选定文档不存在或已删除，请刷新来源列表")
			}
			if text.Len() == 0 {
				return "（当前账号没有文档。）", nil
			}
			return text.String(), nil
		}},
		{ID: "repositories", Label: "GitHub 仓库", Description: "已连接仓库的名称和分支，不包含访问令牌。", List: func(_ context.Context, a *App, u User) ([]aiContextItem, error) {
			workspace, err := a.aiWorkspace(u.ID)
			if err != nil {
				return nil, err
			}
			items := []aiContextItem{}
			for _, r := range workspace.Repositories {
				items = append(items, aiContextItem{ID: r.ID, Label: r.Owner + "/" + r.Repo, Description: r.Branch})
			}
			return items, nil
		}, Read: func(_ context.Context, a *App, u User, ids []string) (string, error) {
			workspace, err := a.aiWorkspace(u.ID)
			if err != nil {
				return "", err
			}
			wanted := make(map[string]bool)
			for _, id := range ids {
				wanted[id] = true
			}
			var text strings.Builder
			for _, r := range workspace.Repositories {
				if len(ids) > 0 && !wanted[r.ID] {
					continue
				}
				delete(wanted, r.ID)
				fmt.Fprintf(&text, "仓库 [%s] %s/%s，分支：%s\n", r.ID, r.Owner, r.Repo, r.Branch)
			}
			if len(wanted) > 0 {
				return "", errors.New("选定仓库不存在或已移除，请刷新来源列表")
			}
			if text.Len() == 0 {
				return "（当前账号没有已连接仓库。）", nil
			}
			return text.String(), nil
		}},
	}, jenkinsContextProvider(), k8sContextProvider(), cloudContextProvider())
}
func (a *App) resolveAIContext(ctx context.Context, u User, selections []aiContextSelection) (aiContextResult, error) {
	result := aiContextResult{Sources: []string{}}
	if len(selections) > len(a.aiContextProviders) {
		return result, errors.New("来源选择无效")
	}
	seen := map[string]bool{}
	for _, selection := range selections {
		if seen[selection.Source] || len(selection.IDs) > 2000 {
			return result, errors.New("来源重复或条目过多")
		}
		seen[selection.Source] = true
		var provider *aiContextProvider
		for i := range a.aiContextProviders {
			if a.aiContextProviders[i].ID == selection.Source {
				provider = &a.aiContextProviders[i]
				break
			}
		}
		if provider == nil || (provider.Available != nil && !provider.Available(a, u)) {
			return result, errors.New("来源尚未接入或不可用")
		}
		if err := ctx.Err(); err != nil {
			return result, err
		}
		text, err := provider.Read(ctx, a, u, selection.IDs)
		if err != nil {
			return result, err
		}
		result.Text += "\n--- 来源：" + provider.Label + " ---\n" + text + "\n"
		result.Sources = append(result.Sources, provider.Label)
		if len(result.Text) > maxAIContextBytes {
			return result, errors.New("所选来源合计超过 60000 字节，请减少来源或选择具体文档")
		}
	}
	result.Bytes = len(result.Text)
	return result, nil
}
func (a *App) aiContextCatalog(w http.ResponseWriter, r *http.Request, u User) {
	sources := []aiContextSource{}
	for _, provider := range a.aiContextProviders {
		if provider.Available != nil && !provider.Available(a, u) {
			continue
		}
		items, err := provider.List(r.Context(), a, u)
		if err != nil {
			fail(w, 500, "无法读取应用来源，请稍后重试")
			return
		}
		sources = append(sources, aiContextSource{ID: provider.ID, Label: provider.Label, Description: provider.Description, Items: items})
	}
	reply(w, 200, map[string]any{"sources": sources, "maxBytes": maxAIContextBytes})
}
func (a *App) aiContextPreview(w http.ResponseWriter, r *http.Request, u User) {
	var in struct {
		Contexts []aiContextSelection `json:"contexts"`
	}
	if !decode(w, r, &in) {
		return
	}
	result, err := a.resolveAIContext(r.Context(), u, in.Contexts)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	reply(w, 200, result)
}
