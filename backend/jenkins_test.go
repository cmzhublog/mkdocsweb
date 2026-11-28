package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestJenkinsMCPIntegrationAndIsolation(t *testing.T) {
	a, path := setup(t)
	admin := loginTest(t, a, "jenkinsadmin", "admin")
	other := loginTest(t, a, "jenkinsother", "admin")
	reader := loginTest(t, a, "jenkinsreader", "user")
	calls := 0
	server := mcp.NewServer(&mcp.Implementation{Name: "jenkins-test", Version: "1.0.0"}, nil)
	server.AddTool(&mcp.Tool{Name: "list_jobs", Description: "Jobs", InputSchema: map[string]any{"type": "object", "properties": map[string]any{}}}, func(_ context.Context, _ *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		calls++
		data := map[string]any{"jobs": []any{map[string]any{"name": "private-job", "status": "failure"}}}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: `{"jobs":[{"name":"private-job","status":"failure"}]}`}}, StructuredContent: data}, nil
	})
	server.AddTool(&mcp.Tool{Name: "trigger_build", InputSchema: map[string]any{"type": "object"}}, func(_ context.Context, _ *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		t.Error("write tool called")
		return nil, nil
	})
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil)
	transport := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fake-mcp-token-marker" {
			t.Error("missing MCP proxy auth")
		}
		handler.ServeHTTP(w, r)
	}))
	defer transport.Close()
	a.cfg.JenkinsMCPOrigins = transport.URL
	config := map[string]string{"name": "Internal Jenkins", "endpoint": transport.URL + "/mcp", "token": "fake-mcp-token-marker"}
	expectStatus(t, request(t, a, nil, "GET", "/api/jenkins/config", nil), 401)
	expectStatus(t, request(t, a, &reader, "GET", "/api/jenkins/config", nil), 403)
	bad := admin
	bad.csrf = "wrong"
	expectStatus(t, request(t, a, &bad, "PUT", "/api/jenkins/config", config), 403)
	expectStatus(t, request(t, a, &admin, "PUT", "/api/jenkins/config", config), 200)
	w := request(t, a, &admin, "GET", "/api/jenkins/config", nil)
	if strings.Contains(w.Body.String(), "fake-mcp-token-marker") {
		t.Fatal("proxy token leaked")
	}
	w = request(t, a, &admin, "GET", "/api/jenkins/tools", nil)
	expectStatus(t, w, 200)
	if strings.Contains(w.Body.String(), "trigger_build") || !strings.Contains(w.Body.String(), "list_jobs") {
		t.Fatal("tool allowlist failed")
	}
	w = request(t, a, &admin, "POST", "/api/jenkins/call", map[string]any{"tool": "list_jobs", "args": map[string]any{}})
	expectStatus(t, w, 200)
	var result struct {
		Snapshot jenkinsSnapshot `json:"snapshot"`
	}
	json.Unmarshal(w.Body.Bytes(), &result)
	if result.Snapshot.ID == "" || calls != 1 || !strings.Contains(w.Body.String(), "private-job") {
		t.Fatal("missing MCP result")
	}
	w = request(t, a, &other, "GET", "/api/jenkins/history", nil)
	expectStatus(t, w, 200)
	if strings.Contains(w.Body.String(), "private-job") {
		t.Fatal("history crossed accounts")
	}
	expectStatus(t, request(t, a, &admin, "POST", "/api/jenkins/call", map[string]any{"tool": "trigger_build", "args": map[string]any{}}), 400)
	refs := map[string]any{"contexts": []aiContextSelection{{Source: "jenkins", IDs: []string{result.Snapshot.ID}}}}
	w = request(t, a, &admin, "POST", "/api/ai/context/preview", refs)
	expectStatus(t, w, 200)
	if !strings.Contains(w.Body.String(), "private-job") {
		t.Fatal("MCP result not available to AI")
	}
	expectStatus(t, request(t, a, &other, "POST", "/api/ai/context/preview", refs), 400)
	expectStatus(t, request(t, a, &reader, "POST", "/api/ai/context/preview", refs), 400)
	dump, err := encryptedTestDump(a.store, path)
	if err != nil || strings.Contains(string(dump), "private-job") || strings.Contains(string(dump), "fake-mcp-token-marker") {
		t.Fatal("MCP state not encrypted")
	}
	expectStatus(t, request(t, a, &admin, "DELETE", "/api/jenkins/config", nil), 200)
	expectStatus(t, request(t, a, &admin, "POST", "/api/ai/context/preview", refs), 400)
}
func TestJenkinsBoundaries(t *testing.T) {
	a, _ := setup(t)
	a.cfg.JenkinsMCPOrigins = "http://jenkins-mcp:8000,https://mcp.example.com"
	for _, endpoint := range []string{"http://169.254.169.254/mcp", "http://jenkins-mcp:8000.evil/mcp", "http://name:password@jenkins-mcp:8000/mcp", "http://jenkins-mcp:8000/mcp?token=secret", "file:///tmp/mcp"} {
		if a.validJenkinsEndpoint(endpoint) {
			t.Fatalf("endpoint allowed: %s", endpoint)
		}
	}
	if !a.validJenkinsEndpoint("http://jenkins-mcp:8000/mcp") {
		t.Fatal("internal MCP endpoint rejected")
	}
	cases := []struct {
		tool string
		args map[string]any
	}{
		{"execute_script", map[string]any{}},
		{"get_build_console", map[string]any{"job_path": "app", "tail_lines": float64(0)}},
		{"get_build_console", map[string]any{"job_path": "app", "regex": true}},
		{"get_build_info", map[string]any{"job_path": "https://foreign/job/x"}},
		{"get_build_artifact", map[string]any{"job_path": "app", "relative_path": "../secret"}},
		{"list_jobs", map[string]any{"unexpected": "value"}},
	}
	for _, item := range cases {
		if validateJenkinsArgs(item.tool, item.args) == nil {
			t.Fatalf("unsafe args accepted: %s", item.tool)
		}
	}
}
