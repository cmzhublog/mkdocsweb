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

func TestK8sMCPIntegrationAndIsolation(t *testing.T) {
	a, path := setup(t)
	admin := loginTest(t, a, "k8sadmin", "admin")
	other := loginTest(t, a, "k8sother", "admin")
	reader := loginTest(t, a, "k8sreader", "user")
	calls := 0
	server := mcp.NewServer(&mcp.Implementation{Name: "k8s-test", Version: "1.0.0"}, nil)
	server.AddTool(&mcp.Tool{Name: "pods_list_in_namespace", Description: "Jobs", InputSchema: map[string]any{"type": "object", "properties": map[string]any{}}}, func(_ context.Context, _ *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		calls++
		data := map[string]any{"jobs": []any{map[string]any{"name": "private-pod", "status": "failure"}}}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: `{"jobs":[{"name":"private-pod","status":"failure"}]}`}}, StructuredContent: data}, nil
	})
	server.AddTool(&mcp.Tool{Name: "pods_delete", InputSchema: map[string]any{"type": "object"}}, func(_ context.Context, _ *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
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
	a.cfg.K8sMCPOrigins = transport.URL
	config := map[string]string{"name": "Production K8s", "endpoint": transport.URL + "/mcp", "token": "fake-mcp-token-marker"}
	expectStatus(t, request(t, a, nil, "GET", "/api/k8s/config", nil), 401)
	expectStatus(t, request(t, a, &reader, "GET", "/api/k8s/config", nil), 403)
	bad := admin
	bad.csrf = "wrong"
	expectStatus(t, request(t, a, &bad, "PUT", "/api/k8s/config", config), 403)
	expectStatus(t, request(t, a, &admin, "PUT", "/api/k8s/config", config), 200)
	w := request(t, a, &admin, "GET", "/api/k8s/config", nil)
	if strings.Contains(w.Body.String(), "fake-mcp-token-marker") {
		t.Fatal("proxy token leaked")
	}
	w = request(t, a, &admin, "GET", "/api/k8s/tools", nil)
	expectStatus(t, w, 200)
	if strings.Contains(w.Body.String(), "pods_delete") || !strings.Contains(w.Body.String(), "pods_list_in_namespace") {
		t.Fatal("tool allowlist failed")
	}
	w = request(t, a, &admin, "POST", "/api/k8s/call", map[string]any{"tool": "pods_list_in_namespace", "args": map[string]any{"context": "prod", "namespace": "default"}})
	expectStatus(t, w, 200)
	var result struct {
		Snapshot k8sSnapshot `json:"snapshot"`
	}
	json.Unmarshal(w.Body.Bytes(), &result)
	if result.Snapshot.ID == "" || calls != 1 || !strings.Contains(w.Body.String(), "private-pod") {
		t.Fatal("missing MCP result")
	}
	w = request(t, a, &other, "GET", "/api/k8s/history", nil)
	expectStatus(t, w, 200)
	if strings.Contains(w.Body.String(), "private-pod") {
		t.Fatal("history crossed accounts")
	}
	expectStatus(t, request(t, a, &admin, "POST", "/api/k8s/call", map[string]any{"tool": "pods_delete", "args": map[string]any{"context": "prod", "namespace": "default"}}), 400)
	refs := map[string]any{"contexts": []aiContextSelection{{Source: "k8s", IDs: []string{result.Snapshot.ID}}}}
	w = request(t, a, &admin, "POST", "/api/ai/context/preview", refs)
	expectStatus(t, w, 200)
	if !strings.Contains(w.Body.String(), "private-pod") {
		t.Fatal("MCP result not available to AI")
	}
	expectStatus(t, request(t, a, &other, "POST", "/api/ai/context/preview", refs), 400)
	expectStatus(t, request(t, a, &reader, "POST", "/api/ai/context/preview", refs), 400)
	dump, err := encryptedTestDump(a.store, path)
	if err != nil || strings.Contains(string(dump), "private-pod") || strings.Contains(string(dump), "fake-mcp-token-marker") {
		t.Fatal("MCP state not encrypted")
	}
	expectStatus(t, request(t, a, &admin, "DELETE", "/api/k8s/config", nil), 200)
	expectStatus(t, request(t, a, &admin, "POST", "/api/ai/context/preview", refs), 400)
}

func TestK8sBoundaries(t *testing.T) {
	a, _ := setup(t)
	a.cfg.K8sMCPOrigins = "http://k8s-mcp:8080"
	for _, endpoint := range []string{"http://169.254.169.254/mcp", "http://k8s-mcp:8080.evil/mcp", "http://name:password@k8s-mcp:8080/mcp", "http://k8s-mcp:8080/mcp?token=secret", "file:///tmp/mcp"} {
		if a.validK8sEndpoint(endpoint) {
			t.Fatalf("endpoint allowed: %s", endpoint)
		}
	}
	if !a.validK8sEndpoint("http://k8s-mcp:8080/mcp") {
		t.Fatal("internal endpoint rejected")
	}
	cases := []struct {
		tool string
		args map[string]any
	}{
		{"pods_exec", map[string]any{"context": "prod", "namespace": "default", "command": "id"}},
		{"configuration_view", map[string]any{}},
		{"pods_get", map[string]any{"context": "prod", "namespace": "default", "name": "../secret"}},
		{"pods_log", map[string]any{"context": "prod", "namespace": "default", "name": "web", "tail": float64(0)}},
		{"pods_log", map[string]any{"context": "prod", "namespace": "default", "name": "web", "previous": "true"}},
		{"pods_list_in_namespace", map[string]any{"context": "prod"}},
		{"pods_list_in_namespace", map[string]any{"namespace": "default"}},
		{"pods_list_in_namespace", map[string]any{"context": "prod", "namespace": "default", "limit": float64(201)}},
		{"pods_list_in_namespace", map[string]any{"context": "prod", "namespace": "default", "command": "id"}},
		{"resources_list", map[string]any{"context": "prod", "namespace": "default", "kind": "Secret", "apiVersion": "v1"}},
		{"resources_list", map[string]any{"context": "prod", "namespace": "default", "kind": "ConfigMap", "apiVersion": "v1"}},
		{"resources_list", map[string]any{"context": "prod", "namespace": "default", "kind": "Deployment", "apiVersion": "v1"}},
	}
	for _, c := range cases {
		if validateK8sArgs(c.tool, c.args) == nil {
			t.Fatalf("unsafe query accepted: %s %v", c.tool, c.args)
		}
	}
	logs := map[string]any{"context": "prod", "namespace": "default", "name": "web", "previous": true}
	if err := validateK8sArgs("pods_log", logs); err != nil || logs["tail"] != float64(200) {
		t.Fatalf("log defaults: %v %v", logs, err)
	}
	events := map[string]any{"context": "prod", "namespace": "default"}
	if err := validateK8sArgs("events_list", events); err != nil || events["fieldSelector"] != "type=Warning" || events["limit"] != float64(100) {
		t.Fatalf("event defaults: %v %v", events, err)
	}
	nodes := map[string]any{"context": "prod", "namespace": "default", "kind": "Node", "apiVersion": "v1"}
	if err := validateK8sArgs("resources_list", nodes); err != nil || nodes["namespace"] != nil {
		t.Fatalf("node scope: %v %v", nodes, err)
	}
}
