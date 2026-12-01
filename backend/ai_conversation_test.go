package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestAIMultiroundContextCorrectionsAndRecovery(t *testing.T) {
	a, path := setup(t)
	alice := loginTest(t, a, "chatalice", "user")
	bob := loginTest(t, a, "chatbob", "admin")
	expectStatus(t, request(t, a, &alice, "PUT", "/api/ai/config", map[string]string{"key": "sk-chat-secret-marker", "model": defaultAIModel}), 200)
	expectStatus(t, request(t, a, &bob, "PUT", "/api/ai/config", map[string]string{"key": "sk-chat-bob-marker", "model": defaultAIModel}), 200)
	calls := 0
	failed := false
	a.client.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		raw, _ := io.ReadAll(r.Body)
		var payload struct {
			Messages []aiChatMessage `json:"messages"`
		}
		if json.Unmarshal(raw, &payload) != nil {
			t.Fatal("invalid payload")
		}
		if strings.Contains(string(raw), "sk-chat-secret-marker") {
			t.Fatal("secret in conversation")
		}
		if calls == 2 {
			if len(payload.Messages) != 4 || payload.Messages[1].Role != "user" || payload.Messages[2].Role != "assistant" || !strings.Contains(payload.Messages[1].Content, "private-source-marker") || payload.Messages[2].Content != "# 初次分析\n先检查镜像" || !strings.Contains(payload.Messages[3].Content, "理解偏了，请分析网络") || !strings.Contains(payload.Messages[3].Content, "用户手动保留的证据") {
				t.Fatal("history, correction or edited draft missing", string(raw))
			}
		}
		if failed {
			return &http.Response{StatusCode: 500, Body: io.NopCloser(strings.NewReader("private upstream error"))}, nil
		}
		answer := "# 初次分析\n先检查镜像"
		if calls > 1 {
			answer = "# 修正后的分析\n根据你的补充，检查网络。"
		}
		body, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": answer}, "finish_reason": "stop"}}})
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(body)))}, nil
	})
	w := request(t, a, &alice, "POST", "/api/ai/generate", map[string]any{"kind": "assistant", "title": "排查部署", "source": "private-source-marker", "instructions": "分析失败原因"})
	expectStatus(t, w, 200)
	var response struct {
		Conversation aiConversation `json:"conversation"`
	}
	json.Unmarshal(w.Body.Bytes(), &response)
	c := response.Conversation
	if c.ID == "" || c.Revision != 1 || len(c.Messages) != 2 {
		t.Fatal("first turn not stored")
	}
	correction := map[string]any{"conversationId": c.ID, "revision": c.Revision, "message": "理解偏了，请分析网络", "draft": "# 用户手动保留的证据"}
	expectStatus(t, request(t, a, &bob, "POST", "/api/ai/generate", correction), 409)
	bad := alice
	bad.csrf = "bad"
	expectStatus(t, request(t, a, &bad, "POST", "/api/ai/generate", correction), 403)
	w = request(t, a, &alice, "POST", "/api/ai/generate", correction)
	expectStatus(t, w, 200)
	json.Unmarshal(w.Body.Bytes(), &response)
	c = response.Conversation
	if c.Revision != 2 || len(c.Messages) != 4 {
		t.Fatal("followup not appended")
	}
	expectStatus(t, request(t, a, &alice, "POST", "/api/ai/generate", correction), 409)
	w = request(t, a, &alice, "GET", "/api/ai/conversation", nil)
	expectStatus(t, w, 200)
	if !strings.Contains(w.Body.String(), "理解偏了") || !strings.Contains(w.Body.String(), "初次分析") {
		t.Fatal("history not recoverable")
	}
	w = request(t, a, &bob, "GET", "/api/ai/conversation", nil)
	if strings.Contains(w.Body.String(), "private-source-marker") {
		t.Fatal("history crossed accounts")
	}
	failed = true
	expectStatus(t, request(t, a, &alice, "POST", "/api/ai/generate", map[string]any{"conversationId": c.ID, "revision": c.Revision, "message": "继续排查 DNS"}), 502)
	current, e := a.loadAIConversation(alice.user.ID)
	if e != nil || current.Revision != 2 || len(current.Messages) != 4 {
		t.Fatal("failed turn changed history")
	}
	dump, e := encryptedTestDump(a.store, path)
	if e != nil || strings.Contains(string(dump), "private-source-marker") || strings.Contains(string(dump), "理解偏了") {
		t.Fatal("conversation not encrypted")
	}
	expectStatus(t, request(t, a, &alice, "DELETE", "/api/ai/conversation", map[string]any{"id": c.ID, "revision": 1}), 409)
	expectStatus(t, request(t, a, &alice, "DELETE", "/api/ai/conversation", map[string]any{"id": c.ID, "revision": 2}), 200)
	w = request(t, a, &alice, "GET", "/api/ai/conversation", nil)
	if !strings.Contains(w.Body.String(), `"conversation":null`) {
		t.Fatal("new conversation failed")
	}
}
func TestAIConversationLimitsAndSourcePermissions(t *testing.T) {
	a, _ := setup(t)
	user := loginTest(t, a, "chatlimits", "user")
	expectStatus(t, request(t, a, &user, "PUT", "/api/ai/config", map[string]string{"key": "sk-test-limit", "model": defaultAIModel}), 200)
	c := aiConversation{ID: randomID(), Revision: 20, Kind: "assistant", Title: "测试", Contexts: []aiContextSelection{{Source: "application"}}}
	for range 20 {
		c.Messages = append(c.Messages, aiChatMessage{Role: "user", Content: "question"}, aiChatMessage{Role: "assistant", Content: "answer"})
	}
	if e := a.saveAIConversation(user.user.ID, aiConversation{}, c); e != nil {
		t.Fatal(e)
	}
	a.client.Transport = roundTrip(func(*http.Request) (*http.Response, error) {
		t.Error("model called for rejected request")
		return nil, io.EOF
	})
	expectStatus(t, request(t, a, &user, "POST", "/api/ai/generate", map[string]any{"conversationId": c.ID, "revision": 20, "message": "继续"}), 400)
	next := c
	next.Revision = 1
	next.Messages = []aiChatMessage{{Role: "user", Content: strings.Repeat("x", maxAIConversationBytes)}, {Role: "assistant", Content: "answer"}}
	if e := a.saveAIConversation(user.user.ID, c, next); e != nil {
		t.Fatal(e)
	}
	expectStatus(t, request(t, a, &user, "POST", "/api/ai/generate", map[string]any{"conversationId": c.ID, "revision": 1, "message": "继续"}), 400)
	old := next
	next.Contexts = []aiContextSelection{{Source: "jenkins"}}
	if e := a.saveAIConversation(user.user.ID, old, next); e != nil {
		t.Fatal(e)
	}
	expectStatus(t, request(t, a, &user, "GET", "/api/ai/conversation", nil), 403)
	expectStatus(t, request(t, a, &user, "POST", "/api/ai/generate", map[string]any{"conversationId": c.ID, "revision": 1, "message": "继续"}), 403)
}
