package main

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

func TestCloudBillsSyncIsolationAndAI(t *testing.T) {
	a, path := setup(t)
	admin := loginTest(t, a, "cloudadmin", "admin")
	other := loginTest(t, a, "cloudother", "admin")
	reader := loginTest(t, a, "cloudreader", "user")
	calls := 0
	changed := false
	malformed := false
	server := mcp.NewServer(&mcp.Implementation{Name: "cloud-test", Version: "1"}, nil)
	server.AddTool(&mcp.Tool{Name: "billing_accounts", InputSchema: map[string]any{"type": "object"}}, func(context.Context, *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: `{"accounts":[{"id":"prod","name":"生产账号"},{"id":"test","name":"测试账号"}],"devkitVersion":"1.1.18"}`}}}, nil
	})
	server.AddTool(&mcp.Tool{Name: "billing_query", InputSchema: map[string]any{"type": "object"}}, func(_ context.Context, r *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		calls++
		var args struct {
			Account string `json:"account"`
			Offset  int    `json:"offset"`
		}
		json.Unmarshal(r.Params.Arguments, &args)
		total := 2
		if changed {
			total = 3
		}
		rows := `[{"consume_amount":0.1,"measure_id":1,"service_type_name":"ECS","resource_name":"private-resource"}]`
		if args.Offset > 0 {
			rows = `[{"consume_amount":0.2,"measure_id":1,"service_type_name":"OBS"}]`
		}
		raw := fmt.Sprintf(`{"bill_sums":%s,"total_count":%d,"currency":"CNY"}`, rows, total)
		if malformed {
			raw = `{"bill_sums":[],"currency":"CNY"}`
		}
		data, _ := json.Marshal(map[string]any{"raw": raw, "limit": 1})
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(data)}}}, nil
	})
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer cloud-test-token" {
			t.Error("missing auth")
		}
		handler.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	a.cfg.HuaweiMCPOrigins = upstream.URL
	cfg := map[string]string{"endpoint": upstream.URL + "/mcp", "token": "cloud-test-token"}
	expectStatus(t, request(t, a, nil, "GET", "/api/huaweicloud/config", nil), 401)
	expectStatus(t, request(t, a, &reader, "GET", "/api/huaweicloud/config", nil), 403)
	bad := admin
	bad.csrf = "bad"
	expectStatus(t, request(t, a, &bad, "PUT", "/api/huaweicloud/config", cfg), 403)
	expectStatus(t, request(t, a, &admin, "PUT", "/api/huaweicloud/config", cfg), 200)
	if strings.Contains(request(t, a, &admin, "GET", "/api/huaweicloud/config", nil).Body.String(), "cloud-test-token") {
		t.Fatal("token leaked")
	}
	month := time.Now().AddDate(0, -1, 0).Format("2006-01")
	create := func(account string, restart bool) cloudDataset {
		t.Helper()
		w := request(t, a, &admin, "POST", "/api/huaweicloud/datasets", map[string]any{"account": account, "kind": "summary", "month": month, "restart": restart})
		expectStatus(t, w, 200)
		var d cloudDataset
		json.Unmarshal(w.Body.Bytes(), &d)
		return d
	}
	d := create("prod", false)
	if d.Account != "prod" || d.Complete {
		t.Fatal("invalid dataset")
	}
	w := request(t, a, &admin, "POST", "/api/huaweicloud/sync", map[string]any{"id": d.ID, "offset": 0})
	expectStatus(t, w, 200)
	json.Unmarshal(w.Body.Bytes(), &d)
	if d.Count != 1 || d.Complete {
		t.Fatal("partial not preserved")
	}
	expectStatus(t, request(t, a, &admin, "POST", "/api/huaweicloud/sync", map[string]any{"id": d.ID, "offset": 0}), 409)
	resumed := create("prod", false)
	if resumed.ID != d.ID || resumed.Count != 1 {
		t.Fatal("resume failed")
	}
	changed = true
	expectStatus(t, request(t, a, &admin, "POST", "/api/huaweicloud/sync", map[string]any{"id": d.ID, "offset": 1}), 409)
	changed = false
	malformed = true
	expectStatus(t, request(t, a, &admin, "POST", "/api/huaweicloud/sync", map[string]any{"id": d.ID, "offset": 1}), 502)
	malformed = false
	w = request(t, a, &admin, "POST", "/api/huaweicloud/sync", map[string]any{"id": d.ID, "offset": 1})
	expectStatus(t, w, 200)
	json.Unmarshal(w.Body.Bytes(), &d)
	if !d.Complete || d.Count != 2 {
		t.Fatal("sync not complete")
	}
	before := calls
	expectStatus(t, request(t, a, &admin, "POST", "/api/huaweicloud/sync", map[string]any{"id": d.ID, "offset": 2}), 200)
	if calls != before {
		t.Fatal("complete data refetched")
	}
	w = request(t, a, &admin, "GET", "/api/huaweicloud/bills?id="+d.ID, nil)
	expectStatus(t, w, 200)
	if !strings.Contains(w.Body.String(), `"amount":"0.30000000"`) {
		t.Fatal("decimal sum is inaccurate", w.Body.String())
	}
	expectStatus(t, request(t, a, &admin, "GET", "/api/huaweicloud/bills?id="+d.ID+"&page=9223372036854775807", nil), 400)
	expectStatus(t, request(t, a, &other, "PUT", "/api/huaweicloud/config", cfg), 200)
	expectStatus(t, request(t, a, &other, "GET", "/api/huaweicloud/bills?id="+d.ID, nil), 404)
	refs := map[string]any{"contexts": []aiContextSelection{{Source: "huaweicloud", IDs: []string{d.ID}}}}
	w = request(t, a, &admin, "POST", "/api/ai/context/preview", refs)
	expectStatus(t, w, 200)
	if !strings.Contains(w.Body.String(), "0.30000000") || strings.Contains(w.Body.String(), "private-resource") {
		t.Fatal("AI should receive exact summaries only")
	}
	expectStatus(t, request(t, a, &other, "POST", "/api/ai/context/preview", refs), 400)
	expectStatus(t, request(t, a, &reader, "POST", "/api/ai/context/preview", refs), 400)
	second := create("test", false)
	if second.ID == d.ID {
		t.Fatal("cloud accounts mixed")
	}
	refreshed := create("prod", true)
	if refreshed.ID == d.ID || create("prod", false).ID != refreshed.ID {
		t.Fatal("newest refresh not resumed")
	}
	dump, e := encryptedTestDump(a.store, path)
	if e != nil || strings.Contains(string(dump), "private-resource") || strings.Contains(string(dump), "cloud-test-token") {
		t.Fatal("cloud state not encrypted")
	}
	expectStatus(t, request(t, a, &admin, "DELETE", "/api/huaweicloud/config", nil), 200)
	expectStatus(t, request(t, a, &admin, "POST", "/api/ai/context/preview", refs), 400)
}
func TestCloudBoundaries(t *testing.T) {
	a, _ := setup(t)
	a.cfg.HuaweiMCPOrigins = "http://huaweicloud-mcp:9528"
	for _, s := range []string{"http://169.254.169.254/mcp", "http://huaweicloud-mcp:9528.evil/mcp", "http://x:y@huaweicloud-mcp:9528/mcp", "http://huaweicloud-mcp:9528/mcp?token=x", "http://huaweicloud-mcp:9528/other"} {
		if a.validCloudEndpoint(s) {
			t.Fatal("unsafe endpoint", s)
		}
	}
	if !a.validCloudEndpoint("http://huaweicloud-mcp:9528/mcp") {
		t.Fatal("expected internal endpoint")
	}
	for _, s := range []string{"2026-13", "2026-1", "2000-01", "2099-01"} {
		if cloudMonthValid(s) {
			t.Fatal("invalid month", s)
		}
	}
	for _, s := range []string{`{"error_code":"no"}`, `{"bill_sums":null,"total_count":0,"currency":"CNY"}`, `{"bill_sums":[],"currency":"CNY"}`} {
		if _, _, _, e := parseCloudPage("summary", s); e == nil {
			t.Fatal("invalid upstream accepted")
		}
	}
}

func TestCloudDeploymentDefaultAndDisconnect(t *testing.T) {
	a, _ := setup(t)
	a.cfg.HuaweiMCPToken = "deployment-token-marker"
	a.cfg.HuaweiMCPOrigins = "http://huaweicloud-mcp:9528"
	admin := loginTest(t, a, "clouddefault", "admin")
	w := request(t, a, &admin, "GET", "/api/huaweicloud/config", nil)
	expectStatus(t, w, 200)
	if !strings.Contains(w.Body.String(), `"configured":true`) || strings.Contains(w.Body.String(), a.cfg.HuaweiMCPToken) {
		t.Fatal("deployment default failed")
	}
	c, e := a.cloudConnection(admin.user.ID)
	if e != nil || c.Generation == "" {
		t.Fatal("missing generation")
	}
	d := cloudDataset{ID: randomID(), Account: "prod", Month: "2026-01", Kind: "summary"}
	if e = a.saveCloudDataset(admin.user.ID, c, d, 0); e != nil {
		t.Fatal(e)
	}
	expectStatus(t, request(t, a, &admin, "DELETE", "/api/huaweicloud/config", nil), 200)
	w = request(t, a, &admin, "GET", "/api/huaweicloud/config", nil)
	if strings.Contains(w.Body.String(), `"configured":true`) {
		t.Fatal("disconnect re-enabled default")
	}
	if e = a.saveCloudDataset(admin.user.ID, c, d, 0); e == nil {
		t.Fatal("disconnected request persisted")
	}
}

func TestCloudOfficialResponseShapes(t *testing.T) {
	for kind, field := range map[string]string{"summary": "bill_sums", "details": "monthly_records", "transactions": "records", "consumption": "fee_records"} {
		rows, total, currency, e := parseCloudPage(kind, fmt.Sprintf(`{"%s":[{"consume_amount":"-0.1","measure_id":1}],"total_count":1,"currency":"CNY"}`, field))
		if e != nil || len(rows) != 1 || total != 1 || currency != "CNY" {
			t.Fatalf("%s response rejected: %v", kind, e)
		}
		stats := cloudStats(cloudDataset{Rows: rows, Currency: currency})
		if stats["amount"] != "-0.10000000" {
			t.Fatal("refund sign lost")
		}
	}
}

func TestCloudInstalledGateway(t *testing.T) {
	endpoint := os.Getenv("HUAWEICLOUD_SMOKE_ENDPOINT")
	if endpoint == "" {
		t.Skip("installed gateway smoke test not requested")
	}
	token, e := os.ReadFile(os.Getenv("HUAWEICLOUD_SMOKE_TOKEN_FILE"))
	if e != nil {
		t.Fatal("cannot read smoke token")
	}
	a, _ := setup(t)
	parsed, e := url.Parse(endpoint)
	if e != nil {
		t.Fatal(e)
	}
	a.cfg.HuaweiMCPOrigins = parsed.Scheme + "://" + parsed.Host
	var result struct {
		Accounts []cloudAccount `json:"accounts"`
		Version  string         `json:"devkitVersion"`
	}
	if e = a.cloudTool(context.Background(), cloudConnection{Endpoint: endpoint, Token: strings.TrimSpace(string(token))}, "billing_accounts", map[string]any{}, &result); e != nil {
		t.Fatal(e)
	}
	if result.Version != "1.1.18" {
		t.Fatal("unexpected installed version")
	}
}
