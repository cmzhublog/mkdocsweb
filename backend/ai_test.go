package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestAIConnectionAndGeneration(t *testing.T) {
	a, path := setup(t)
	alice := loginTest(t, a, "aialice", "user")
	bob := loginTest(t, a, "aibob", "admin")
	settings := map[string]string{"key": "sk-test-private-ai-marker", "model": defaultAIModel}
	expectStatus(t, request(t, a, nil, "GET", "/api/ai/config", nil), 401)
	bad := alice
	bad.csrf = "wrong"
	expectStatus(t, request(t, a, &bad, "PUT", "/api/ai/config", settings), 403)
	expectStatus(t, request(t, a, &alice, "PUT", "/api/ai/config", settings), 200)
	w := request(t, a, &alice, "GET", "/api/ai/config", nil)
	expectStatus(t, w, 200)
	if strings.Contains(w.Body.String(), settings["key"]) || !strings.Contains(w.Body.String(), `"configured":true`) {
		t.Fatal("unsafe config response")
	}
	w = request(t, a, &bob, "GET", "/api/ai/config", nil)
	if !strings.Contains(w.Body.String(), `"configured":false`) {
		t.Fatal("configuration crossed accounts")
	}
	input := map[string]string{"kind": "procedure", "title": "Nginx 更新", "source": "nginx -t", "instructions": "补充校验"}
	expectStatus(t, request(t, a, &bob, "POST", "/api/ai/generate", input), 400)
	calls := 0
	a.client.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.String() != "https://api.deepseek.com/chat/completions" || r.Header.Get("Authorization") != "Bearer "+settings["key"] {
			t.Error("wrong provider or credential")
		}
		raw, _ := io.ReadAll(r.Body)
		if strings.Contains(string(raw), settings["key"]) {
			t.Error("key in model messages")
		}
		var payload struct {
			Model    string                           `json:"model"`
			Messages []struct{ Role, Content string } `json:"messages"`
		}
		if json.Unmarshal(raw, &payload) != nil || payload.Model != defaultAIModel || len(payload.Messages) != 2 || !strings.Contains(payload.Messages[1].Content, "nginx -t") {
			t.Error("invalid completion payload")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"choices":[{"message":{"content":"# 操作文档\n\n执行 nginx -t"},"finish_reason":"stop"}]}`))}, nil
	})
	expectStatus(t, request(t, a, &alice, "PUT", "/api/ai/config", map[string]string{"key": "", "model": defaultAIModel}), 200)
	w = request(t, a, &alice, "POST", "/api/ai/generate", input)
	expectStatus(t, w, 200)
	if !strings.Contains(w.Body.String(), "操作文档") || calls != 1 {
		t.Fatal("generation failed")
	}
	input["kind"] = "invalid"
	expectStatus(t, request(t, a, &alice, "POST", "/api/ai/generate", input), 400)
	input["kind"] = "record"
	a.client.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 401, Body: io.NopCloser(strings.NewReader(settings["key"]))}, nil
	})
	w = request(t, a, &alice, "POST", "/api/ai/generate", input)
	expectStatus(t, w, 502)
	if strings.Contains(w.Body.String(), settings["key"]) {
		t.Fatal("upstream error leaked secret")
	}
	a.aiMu.Lock()
	a.aiBusy[alice.user.ID] = true
	a.aiMu.Unlock()
	expectStatus(t, request(t, a, &alice, "POST", "/api/ai/generate", input), 429)
	a.aiMu.Lock()
	delete(a.aiBusy, alice.user.ID)
	a.aiMu.Unlock()
	raw, err := encryptedTestDump(a.store, path)
	if err != nil || strings.Contains(string(raw), settings["key"]) {
		t.Fatal("AI key not encrypted")
	}
	expectStatus(t, request(t, a, &alice, "DELETE", "/api/ai/config", nil), 200)
	expectStatus(t, request(t, a, &alice, "POST", "/api/ai/generate", input), 400)
}

func TestAISavePreservesLatestWorkspaceAndIsIdempotent(t *testing.T) {
	a, _ := setup(t)
	alice := loginTest(t, a, "aidocalice", "user")
	bob := loginTest(t, a, "aidocbob", "user")
	original := workspaceBody(0, "original private content")
	original["workspace"].(map[string]any)["settings"] = map[string]string{"font": "kaiti", "theme": "dark"}
	expectStatus(t, request(t, a, &alice, "PUT", "/api/workspace", original), 200)
	draft := map[string]string{"id": "test-ai-note-123456789", "title": "工作记录", "content": "# 工作记录\n\n已完成验证"}
	for range 2 {
		expectStatus(t, request(t, a, &alice, "POST", "/api/ai/documents", draft), 200)
	}
	w := request(t, a, &alice, "GET", "/api/workspace", nil)
	var d Document
	if json.Unmarshal(w.Body.Bytes(), &d) != nil || d.Revision != 2 || !validWorkspace(d.Workspace) {
		t.Fatalf("invalid append or duplicate: %s", w.Body)
	}
	var workspace struct {
		Notes    []struct{ ID string } `json:"notes"`
		ActiveID string                `json:"activeId"`
		Settings map[string]string     `json:"settings"`
	}
	json.Unmarshal(d.Workspace, &workspace)
	if len(workspace.Notes) != 2 || workspace.ActiveID != draft["id"] || workspace.Settings["font"] != "kaiti" || !strings.Contains(string(d.Workspace), "original private content") {
		t.Fatal("append overwrote existing data")
	}
	expectStatus(t, request(t, a, &alice, "PUT", "/api/workspace", workspaceBody(1, "stale editor")), 409)
	w = request(t, a, &bob, "GET", "/api/workspace", nil)
	if strings.Contains(w.Body.String(), "工作记录") {
		t.Fatal("document crossed accounts")
	}
	expectStatus(t, request(t, a, &bob, "POST", "/api/ai/documents", draft), 200)
	w = request(t, a, &bob, "GET", "/api/workspace", nil)
	json.Unmarshal(w.Body.Bytes(), &d)
	if !validWorkspace(d.Workspace) {
		t.Fatal("first workspace invalid")
	}
	draft["content"] = "changed"
	expectStatus(t, request(t, a, &alice, "POST", "/api/ai/documents", draft), 409)
}
