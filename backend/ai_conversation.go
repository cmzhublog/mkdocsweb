package main

import (
	"errors"
	"net/http"
	"os"
)

const maxAIConversationBytes = 220000
const maxAIConversationRounds = 20

type aiChatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}
type aiConversation struct {
	ID             string               `json:"id"`
	Revision       int                  `json:"revision"`
	Kind           string               `json:"kind"`
	Title          string               `json:"title"`
	Source         string               `json:"source"`
	Instructions   string               `json:"instructions"`
	Contexts       []aiContextSelection `json:"contexts"`
	InitialContext string               `json:"initialContext"`
	LastContext    string               `json:"lastContext"`
	Sources        []string             `json:"sources"`
	Messages       []aiChatMessage      `json:"messages"`
	Model          string               `json:"model"`
	UpdatedAt      int64                `json:"updatedAt"`
	Truncated      bool                 `json:"truncated"`
}

func aiConversationKey(id string) string { return id + ":ai:conversation" }
func (a *App) loadAIConversation(id string) (aiConversation, error) {
	var c aiConversation
	e := a.store.db.View(func(tx *recordTx) error { return a.store.get(tx, "credentials", aiConversationKey(id), &c) })
	if errors.Is(e, os.ErrNotExist) {
		e = nil
	}
	return c, e
}
func (a *App) aiConversationAllowed(u User, c aiConversation) bool {
	for _, ref := range c.Contexts {
		found := false
		for _, p := range a.aiContextProviders {
			if p.ID == ref.Source {
				found = p.Available == nil || p.Available(a, u)
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}
func (a *App) aiConversationAPI(w http.ResponseWriter, r *http.Request, u User) {
	if r.Method != "GET" && r.Method != "DELETE" {
		fail(w, 405, "请求方法不支持")
		return
	}
	c, e := a.loadAIConversation(u.ID)
	if e != nil {
		fail(w, 500, "读取 AI 会话失败")
		return
	}
	if r.Method == "GET" {
		if c.ID == "" {
			reply(w, 200, map[string]any{"conversation": nil})
			return
		}
		if !a.aiConversationAllowed(u, c) {
			fail(w, 403, "当前权限无法读取此会话来源，请开始新的分析")
			return
		}
		reply(w, 200, map[string]any{"conversation": c})
		return
	}
	var in struct {
		ID       string `json:"id"`
		Revision int    `json:"revision"`
	}
	if !decode(w, r, &in) {
		return
	}
	a.aiMu.Lock()
	defer a.aiMu.Unlock()
	if a.aiBusy[u.ID] {
		fail(w, 429, "分析正在进行，请等待完成后再开始新会话")
		return
	}
	e = a.store.db.Update(func(tx *recordTx) error {
		var current aiConversation
		err := a.store.get(tx, "credentials", aiConversationKey(u.ID), &current)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if current.ID != in.ID || current.Revision != in.Revision {
			return errConflict
		}
		return tx.Delete("credentials", aiConversationKey(u.ID))
	})
	if errors.Is(e, errConflict) {
		fail(w, 409, "会话已在其他页面更新，请刷新后重试")
		return
	}
	if e != nil {
		fail(w, 500, "清理 AI 会话失败")
		return
	}
	reply(w, 200, map[string]bool{"ok": true})
}
func (a *App) saveAIConversation(user string, previous, next aiConversation) error {
	return a.store.db.Update(func(tx *recordTx) error {
		var current aiConversation
		e := a.store.get(tx, "credentials", aiConversationKey(user), &current)
		if e != nil && !errors.Is(e, os.ErrNotExist) {
			return e
		}
		if current.ID != previous.ID || current.Revision != previous.Revision {
			return errConflict
		}
		return a.store.put(tx, "credentials", aiConversationKey(user), next)
	})
}
