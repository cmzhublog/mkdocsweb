package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type jenkinsConnection struct {
	Name     string `json:"name"`
	Endpoint string `json:"endpoint"`
	Token    string `json:"token,omitempty"`
}
type jenkinsSnapshot struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Tool      string `json:"tool"`
	Text      string `json:"text"`
	CreatedAt int64  `json:"createdAt"`
	Truncated bool   `json:"truncated"`
}
type jenkinsToolDefinition struct {
	Name  string   `json:"name"`
	Label string   `json:"label"`
	Args  []string `json:"args"`
}

var jenkinsReadTools = []jenkinsToolDefinition{
	{"list_jobs", "任务列表", []string{"path"}},
	{"get_job_status", "任务状态", []string{"job_path", "include_recent"}},
	{"get_recent_builds", "最近构建", []string{"job_path", "count"}},
	{"get_build_info", "构建详情", []string{"job_path", "build_number"}},
	{"get_build_console", "构建日志", []string{"job_path", "build_number", "tail_lines", "pattern", "context", "regex"}},
	{"list_queue", "构建队列", []string{}},
	{"list_running", "运行中的构建", []string{}},
	{"list_build_artifacts", "构建产物列表", []string{"job_path", "build_number"}},
	{"get_build_artifact", "读取文本产物", []string{"job_path", "build_number", "relative_path", "max_bytes"}},
	{"get_pipeline_definition", "流水线定义", []string{"job_path"}},
	{"walk_jobs", "遍历任务", []string{"path", "depth", "max_jobs", "status", "kind"}},
	{"search_jobs", "搜索任务", []string{"pattern", "root", "depth", "max_jobs", "status", "kind", "regex"}},
}

func jenkinsKey(id string) string        { return id + ":mcp:jenkins" }
func jenkinsHistoryKey(id string) string { return id + ":mcp:jenkins:history" }
func (a *App) jenkinsConnection(id string) (jenkinsConnection, error) {
	var cfg jenkinsConnection
	err := a.store.db.View(func(tx *recordTx) error { return a.store.get(tx, "credentials", jenkinsKey(id), &cfg) })
	if errors.Is(err, os.ErrNotExist) {
		err = nil
	}
	return cfg, err
}
func (a *App) jenkinsHistory(id string) ([]jenkinsSnapshot, error) {
	history := []jenkinsSnapshot{}
	err := a.store.db.View(func(tx *recordTx) error { return a.store.get(tx, "credentials", jenkinsHistoryKey(id), &history) })
	if errors.Is(err, os.ErrNotExist) {
		err = nil
	}
	return history, err
}
func (a *App) validJenkinsEndpoint(endpoint string) bool {
	parsed, err := url.Parse(endpoint)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || len(endpoint) > 2048 {
		return false
	}
	origin := parsed.Scheme + "://" + parsed.Host
	for _, allowed := range strings.Split(a.cfg.JenkinsMCPOrigins, ",") {
		if strings.EqualFold(origin, strings.TrimSpace(allowed)) {
			return true
		}
	}
	return false
}
func (a *App) jenkinsConfig(w http.ResponseWriter, r *http.Request, u User) {
	cfg, err := a.jenkinsConnection(u.ID)
	if err != nil {
		fail(w, 500, "无法读取 Jenkins 连接")
		return
	}
	switch r.Method {
	case "GET":
	case "PUT":
		var in jenkinsConnection
		if !decode(w, r, &in) {
			return
		}
		in.Name = strings.TrimSpace(in.Name)
		in.Endpoint = strings.TrimSpace(in.Endpoint)
		in.Token = strings.TrimSpace(in.Token)
		if in.Name == "" || utf8.RuneCountInString(in.Name) > 60 || !a.validJenkinsEndpoint(in.Endpoint) || len(in.Token) > 4096 || strings.ContainsAny(in.Token, "\r\n\t ") {
			fail(w, 400, "连接格式无效，MCP 地址必须位于部署配置 JENKINS_MCP_ALLOWED_ORIGINS 的允许范围内")
			return
		}
		if in.Token == "" && in.Endpoint == cfg.Endpoint {
			in.Token = cfg.Token
		}
		err = a.store.db.Update(func(tx *recordTx) error {
			var old jenkinsConnection
			e := a.store.get(tx, "credentials", jenkinsKey(u.ID), &old)
			if e != nil && !errors.Is(e, os.ErrNotExist) {
				return e
			}
			if old.Endpoint != in.Endpoint {
				if e := tx.Delete("credentials", jenkinsHistoryKey(u.ID)); e != nil {
					return e
				}
			}
			return a.store.put(tx, "credentials", jenkinsKey(u.ID), in)
		})
		cfg = in
	case "DELETE":
		err = a.store.db.Update(func(tx *recordTx) error {
			if e := tx.Delete("credentials", jenkinsHistoryKey(u.ID)); e != nil {
				return e
			}
			return tx.Delete("credentials", jenkinsKey(u.ID))
		})
		cfg = jenkinsConnection{}
	default:
		fail(w, 405, "请求方法不支持")
		return
	}
	if err != nil {
		fail(w, 500, "保存 Jenkins 连接失败")
		return
	}
	reply(w, 200, map[string]any{"configured": cfg.Endpoint != "", "name": cfg.Name, "endpoint": cfg.Endpoint, "hasToken": cfg.Token != "", "allowedOrigins": a.cfg.JenkinsMCPOrigins})
}

type mcpHTTPTransport struct {
	base  http.RoundTripper
	token string
}

func (t mcpHTTPTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	cloned := r.Clone(r.Context())
	cloned.Header = r.Header.Clone()
	if t.token != "" {
		cloned.Header.Set("Authorization", "Bearer "+t.token)
	}
	response, err := t.base.RoundTrip(cloned)
	if err == nil {
		response.Body = http.MaxBytesReader(nil, response.Body, 2<<20)
	}
	return response, err
}
func (a *App) connectJenkins(ctx context.Context, cfg jenkinsConnection) (*mcp.ClientSession, error) {
	if !a.validJenkinsEndpoint(cfg.Endpoint) {
		return nil, errors.New("MCP 地址不在允许范围内，请检查部署配置")
	}
	transport := a.client.Transport
	if transport == nil {
		transport = http.DefaultTransport
	}
	client := &http.Client{Transport: mcpHTTPTransport{base: transport, token: cfg.Token}, Timeout: 35 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("redirect refused") }}
	sdk := mcp.NewClient(&mcp.Implementation{Name: "mkdocsweb", Version: "0.1.0"}, nil)
	session, err := sdk.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: cfg.Endpoint, HTTPClient: client, MaxRetries: -1, DisableStandaloneSSE: true}, nil)
	if err != nil {
		return nil, errors.New("无法连接 Jenkins MCP，请检查服务地址、内部网络及代理鉴权")
	}
	return session, nil
}
func allowedJenkinsTool(name string) *jenkinsToolDefinition {
	for i := range jenkinsReadTools {
		if jenkinsReadTools[i].Name == name {
			return &jenkinsReadTools[i]
		}
	}
	return nil
}
func validateJenkinsArgs(tool string, args map[string]any) error {
	definition := allowedJenkinsTool(tool)
	if definition == nil {
		return errors.New("该工具不在 Jenkins 只读白名单中")
	}
	for name, value := range args {
		allowed := false
		for _, key := range definition.Args {
			if key == name {
				allowed = true
				break
			}
		}
		if !allowed {
			return fmt.Errorf("工具参数不支持：%s", name)
		}
		switch name {
		case "regex":
			if value != false {
				return errors.New("仅支持普通文本搜索")
			}
		case "count", "include_recent", "depth", "max_jobs", "tail_lines", "context", "max_bytes":
			number, ok := value.(float64)
			limit := float64(50)
			minimum := float64(1)
			switch name {
			case "include_recent", "context":
				minimum = 0
			case "depth":
				limit = 5
			case "max_jobs":
				limit = 200
			case "tail_lines":
				limit = 2000
			case "max_bytes":
				limit = 100000
			}
			if !ok || number != float64(int64(number)) || number < minimum || number > limit {
				return fmt.Errorf("参数 %s 超出允许范围", name)
			}
		case "build_number":
			switch v := value.(type) {
			case float64:
				if v < 1 || v != float64(int64(v)) {
					return errors.New("构建编号无效")
				}
			case string:
				if len(v) > 60 || strings.ContainsAny(v, "/\\?&# \r\n") {
					return errors.New("构建编号无效")
				}
			default:
				return errors.New("构建编号无效")
			}
		default:
			text, ok := value.(string)
			if !ok || len(text) > 2048 || strings.ContainsAny(text, "\x00\r\n") {
				return errors.New("工具参数格式无效")
			}
			if name == "job_path" || name == "path" || name == "root" || name == "relative_path" {
				if strings.Contains(text, "://") || strings.Contains(text, "\\") || strings.Contains(text, "..") || strings.HasPrefix(text, "/") {
					return errors.New("请填写相对任务或产物路径")
				}
			}
		}
	}
	if _, ok := args["job_path"]; strings.HasPrefix(tool, "get_") || strings.HasPrefix(tool, "list_build_") {
		if !ok || args["job_path"] == "" {
			return errors.New("请填写任务路径")
		}
	}
	if tool == "get_build_artifact" {
		if args["relative_path"] == nil || args["relative_path"] == "" {
			return errors.New("请填写产物相对路径")
		}
	}
	if tool == "search_jobs" {
		if args["pattern"] == nil || args["pattern"] == "" {
			return errors.New("请填写搜索词")
		}
	}
	if tool == "get_build_console" && args["tail_lines"] == nil {
		args["tail_lines"] = float64(200)
	}
	if tool == "get_build_artifact" && args["max_bytes"] == nil {
		args["max_bytes"] = float64(100000)
	}
	return nil
}
func (a *App) jenkinsTools(w http.ResponseWriter, r *http.Request, u User) {
	cfg, err := a.jenkinsConnection(u.ID)
	if err != nil || cfg.Endpoint == "" {
		fail(w, 400, "请先配置 Jenkins MCP 连接")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	session, err := a.connectJenkins(ctx, cfg)
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	defer session.Close()
	tools := []jenkinsToolDefinition{}
	seen := map[string]bool{}
	processed := 0
	for tool, err := range session.Tools(ctx, nil) {
		if err != nil {
			fail(w, 502, "读取 MCP 工具失败，请检查服务日志")
			return
		}
		processed++
		if def := allowedJenkinsTool(tool.Name); def != nil && !seen[tool.Name] {
			seen[tool.Name] = true
			tools = append(tools, *def)
		}
		if processed >= 100 {
			break
		}
	}
	reply(w, 200, map[string]any{"tools": tools, "name": cfg.Name})
}
func (a *App) jenkinsCall(w http.ResponseWriter, r *http.Request, u User) {
	var in struct {
		Tool string         `json:"tool"`
		Args map[string]any `json:"args"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Args == nil {
		in.Args = map[string]any{}
	}
	if err := validateJenkinsArgs(in.Tool, in.Args); err != nil {
		fail(w, 400, err.Error())
		return
	}
	cfg, err := a.jenkinsConnection(u.ID)
	if err != nil || cfg.Endpoint == "" {
		fail(w, 400, "请先配置 Jenkins MCP 连接")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
	defer cancel()
	session, err := a.connectJenkins(ctx, cfg)
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	defer session.Close()
	result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: in.Tool, Arguments: in.Args})
	if err != nil || result == nil || result.IsError {
		fail(w, 502, "Jenkins 查询失败，请检查任务路径、服务账号权限与 MCP 服务日志")
		return
	}
	var data any = result.StructuredContent
	if data == nil {
		texts := []string{}
		for _, content := range result.Content {
			if item, ok := content.(*mcp.TextContent); ok {
				texts = append(texts, item.Text)
			}
		}
		raw := strings.Join(texts, "\n")
		if json.Unmarshal([]byte(raw), &data) != nil {
			data = map[string]any{"text": raw}
		}
	}
	if object, ok := data.(map[string]any); ok {
		if _, failed := object["error"]; failed {
			fail(w, 502, "Jenkins 返回查询错误，请检查任务路径、服务账号权限及服务日志")
			return
		}
	}
	raw, err := json.MarshalIndent(data, "", "  ")
	if err != nil || len(raw) > 1<<20 {
		fail(w, 502, "查询结果超过 1 MiB，请缩小范围")
		return
	}
	label := allowedJenkinsTool(in.Tool).Label
	if path, ok := in.Args["job_path"].(string); ok {
		label += " · " + path
	}
	snapshot := jenkinsSnapshot{ID: randomID(), Title: label, Tool: in.Tool, Text: string(raw), CreatedAt: time.Now().UnixMilli()}
	if len(snapshot.Text) > 40000 {
		snapshot.Truncated = true
		snapshot.Text = snapshot.Text[:40000]
		for !utf8.ValidString(snapshot.Text) {
			snapshot.Text = snapshot.Text[:len(snapshot.Text)-1]
		}
	}
	err = a.store.db.Update(func(tx *recordTx) error {
		var current jenkinsConnection
		if err := a.store.get(tx, "credentials", jenkinsKey(u.ID), &current); err != nil {
			return err
		}
		if current.Endpoint != cfg.Endpoint || current.Token != cfg.Token {
			return errConflict
		}
		history := []jenkinsSnapshot{}
		err := a.store.get(tx, "credentials", jenkinsHistoryKey(u.ID), &history)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		history = append([]jenkinsSnapshot{snapshot}, history...)
		if len(history) > 10 {
			history = history[:10]
		}
		return a.store.put(tx, "credentials", jenkinsHistoryKey(u.ID), history)
	})
	if err != nil {
		fail(w, 409, "连接已变化或查询记录保存失败，请重新查询")
		return
	}
	reply(w, 200, map[string]any{"data": data, "snapshot": snapshot})
}
func jenkinsContextProvider() aiContextProvider {
	return aiContextProvider{ID: "jenkins", Label: "Jenkins 查询记录", Description: "当前账号在只读控制台执行查询时的快照，包含查询时间；不是实时构建状态。", Available: func(a *App, u User) bool { return u.Role == "admin" }, List: func(_ context.Context, a *App, u User) ([]aiContextItem, error) {
		history, err := a.jenkinsHistory(u.ID)
		items := []aiContextItem{}
		for _, s := range history {
			items = append(items, aiContextItem{ID: s.ID, Label: s.Title, Description: time.UnixMilli(s.CreatedAt).Format(time.RFC3339)})
		}
		return items, err
	}, Read: func(_ context.Context, a *App, u User, ids []string) (string, error) {
		if u.Role != "admin" {
			return "", errors.New("没有 Jenkins 读取权限")
		}
		history, err := a.jenkinsHistory(u.ID)
		if err != nil {
			return "", errors.New("无法读取 Jenkins 查询记录")
		}
		wanted := map[string]bool{}
		for _, id := range ids {
			wanted[id] = true
		}
		var text strings.Builder
		for _, s := range history {
			if len(ids) > 0 && !wanted[s.ID] {
				continue
			}
			delete(wanted, s.ID)
			fmt.Fprintf(&text, "\nJenkins 查询快照 [%s] %s\n查询时间：%s\n只代表查询时的结果，不表示已执行维护操作。\n%s\n", s.ID, s.Title, time.UnixMilli(s.CreatedAt).Format(time.RFC3339), s.Text)
			if s.Truncated {
				text.WriteString("（此快照已截取，完整结果请在控制台重新查询。）\n")
			}
			if text.Len() > maxAIContextBytes {
				return "", errors.New("Jenkins 查询记录过多，请只选择所需快照")
			}
		}
		if len(wanted) > 0 {
			return "", errors.New("查询快照已过期，请返回 Jenkins 控制台重新查询")
		}
		if text.Len() == 0 {
			return "当前账号没有 Jenkins 查询记录，请先在 Jenkins 只读控制台执行查询。", nil
		}
		return text.String(), nil
	}}
}
