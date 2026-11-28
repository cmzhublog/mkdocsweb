package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestAIApplicationContextIsolationAndSelection(t *testing.T) {
	a, _ := setup(t)
	alice := loginTest(t, a, "ctxalice", "user")
	bob := loginTest(t, a, "ctxbob", "admin")
	body := workspaceBody(0, "alice-context-document")
	workspace := body["workspace"].(map[string]any)
	workspace["notes"] = append(workspace["notes"].([]any), map[string]any{"id": "unread-note", "title": "远程文件", "content": "", "updatedAt": 1, "folderId": "root", "remote": map[string]string{"repositoryId": "repo-1", "path": "doc.md", "sha": strings.Repeat("a", 40)}})
	workspace["folders"] = []any{map[string]any{"id": "root", "name": "repo", "parentId": nil, "collapsed": false}}
	workspace["repositories"] = []any{map[string]any{"id": "repo-1", "rootFolderId": "root", "owner": "alice-owner", "repo": "guide", "branch": "main", "token": "never-include-unknown-secret-field"}}
	expectStatus(t, request(t, a, &alice, "PUT", "/api/workspace", body), 200)
	expectStatus(t, request(t, a, &bob, "PUT", "/api/workspace", workspaceBody(0, "bob-context-document")), 200)
	expectStatus(t, request(t, a, nil, "GET", "/api/ai/context", nil), 401)
	w := request(t, a, &alice, "GET", "/api/ai/context", nil)
	expectStatus(t, w, 200)
	if strings.Contains(w.Body.String(), "alice-context-document") || !strings.Contains(w.Body.String(), "unread-note") {
		t.Fatal("catalog should contain labels, not bodies")
	}
	preview := func(s *testSession, refs []aiContextSelection) *aiContextResult {
		t.Helper()
		w := request(t, a, s, "POST", "/api/ai/context/preview", map[string]any{"contexts": refs})
		expectStatus(t, w, 200)
		var result aiContextResult
		if json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatal("invalid preview")
		}
		return &result
	}
	sources := []aiContextSelection{{Source: "application"}, {Source: "documents"}, {Source: "repositories"}}
	result := preview(&alice, sources)
	if !strings.Contains(result.Text, "alice-context-document") || strings.Contains(result.Text, "bob-context-document") || strings.Contains(result.Text, "never-include-unknown-secret-field") || !strings.Contains(result.Text, "正文尚未读取") || !strings.Contains(result.Text, "alice-owner/guide") {
		t.Fatal("context privacy or lazy loading failed")
	}
	result = preview(&bob, sources)
	if strings.Contains(result.Text, "alice-context-document") || strings.Contains(result.Text, "alice-owner") || !strings.Contains(result.Text, "bob-context-document") {
		t.Fatal("admin read another user's context")
	}
	result = preview(&alice, []aiContextSelection{{Source: "documents", IDs: []string{"unread-note"}}})
	if strings.Contains(result.Text, "alice-context-document") || !strings.Contains(result.Text, "远程文件") {
		t.Fatal("specific document selection ignored")
	}
	for _, refs := range [][]aiContextSelection{
		{{Source: "unknown"}}, {{Source: "documents", IDs: []string{"foreign-id"}}}, {{Source: "documents"}, {Source: "documents"}}, {{Source: "application", IDs: []string{"invalid"}}},
	} {
		expectStatus(t, request(t, a, &alice, "POST", "/api/ai/context/preview", map[string]any{"contexts": refs}), 400)
	}
	bad := alice
	bad.csrf = "bad"
	expectStatus(t, request(t, a, &bad, "POST", "/api/ai/context/preview", map[string]any{"contexts": sources}), 403)
	result = preview(&alice, nil)
	if result.Text != "" || len(result.Sources) != 0 {
		t.Fatal("unselected sources included")
	}
}

func TestAIContextAdaptersAndGeneralAssistant(t *testing.T) {
	a, _ := setup(t)
	alice := loginTest(t, a, "ctxadapter", "user")
	called := 0
	a.aiContextProviders = append(a.aiContextProviders, aiContextProvider{
		ID: "test-service", Label: "测试服务", Description: "模块扩展来源",
		List: func(_ context.Context, _ *App, u User) ([]aiContextItem, error) {
			return []aiContextItem{{ID: "build-1", Label: "构建记录"}}, nil
		},
		Read: func(_ context.Context, _ *App, u User, ids []string) (string, error) {
			if u.ID != alice.user.ID {
				t.Fatal("adapter has wrong principal")
			}
			called++
			return "build-1: FAILURE; log: example build output", nil
		},
	})
	expectStatus(t, request(t, a, &alice, "PUT", "/api/ai/config", map[string]string{"key": "sk-context-test", "model": defaultAIModel}), 200)
	a.client.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		raw, _ := io.ReadAll(r.Body)
		var payload struct {
			Messages []struct{ Role, Content string } `json:"messages"`
		}
		if json.Unmarshal(raw, &payload) != nil || len(payload.Messages) != 2 || !strings.Contains(payload.Messages[1].Content, "build-1: FAILURE") || strings.Contains(payload.Messages[1].Content, "sk-context-test") || !strings.Contains(payload.Messages[0].Content, "不能声称") {
			t.Error("general assistant did not receive scoped adapter context")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"choices":[{"message":{"content":"根据测试服务，构建失败。"},"finish_reason":"stop"}]}`))}, nil
	})
	w := request(t, a, &alice, "POST", "/api/ai/generate", map[string]any{"kind": "assistant", "title": "分析构建状态", "contexts": []aiContextSelection{{Source: "test-service", IDs: []string{"build-1"}}}})
	expectStatus(t, w, 200)
	if called != 1 || !strings.Contains(w.Body.String(), "测试服务") {
		t.Fatal("adapter not used or provenance missing")
	}
	a.aiContextProviders[len(a.aiContextProviders)-1].Read = func(_ context.Context, _ *App, _ User, _ []string) (string, error) {
		return strings.Repeat("x", maxAIContextBytes+1), nil
	}
	expectStatus(t, request(t, a, &alice, "POST", "/api/ai/context/preview", map[string]any{"contexts": []aiContextSelection{{Source: "test-service"}}}), 400)
}
