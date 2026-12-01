package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type cloudConnection struct {
	Endpoint   string `json:"endpoint"`
	Token      string `json:"token,omitempty"`
	Generation string `json:"generation,omitempty"`
}
type cloudAccount struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
type cloudDataset struct {
	ID        string                       `json:"id"`
	Account   string                       `json:"account"`
	Name      string                       `json:"name"`
	Month     string                       `json:"month"`
	Kind      string                       `json:"kind"`
	Count     int                          `json:"count"`
	Total     int                          `json:"total"`
	Complete  bool                         `json:"complete"`
	UpdatedAt int64                        `json:"updatedAt"`
	Currency  string                       `json:"currency"`
	Rows      []map[string]json.RawMessage `json:"rows,omitempty"`
}

var cloudAmount = regexp.MustCompile(`^-?[0-9]{1,20}(\.[0-9]{1,12})?([eE][+-]?[0-9]{1,2})?$`)
var cloudID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
var cloudKinds = map[string]string{"summary": "月度汇总", "details": "资源详单", "transactions": "流水账单", "consumption": "资源消费记录"}

func cloudKey(id string) string { return id + ":mcp:huaweicloud" }
func cloudDataKey(u string, c cloudConnection, id string) string {
	return cloudKey(u) + ":" + c.Generation + ":" + id
}
func (a *App) defaultCloudConnection() cloudConnection {
	if a.cfg.HuaweiMCPToken == "" {
		return cloudConnection{}
	}
	endpoint := "http://huaweicloud-mcp:9528/mcp"
	digest := sha256.Sum256([]byte(endpoint + a.cfg.HuaweiMCPToken))
	return cloudConnection{Endpoint: endpoint, Token: a.cfg.HuaweiMCPToken, Generation: fmt.Sprintf("%x", digest[:16])}
}
func (a *App) cloudConnection(id string) (cloudConnection, error) {
	var c cloudConnection
	e := a.store.db.View(func(tx *recordTx) error { return a.store.get(tx, "credentials", cloudKey(id), &c) })
	if errors.Is(e, os.ErrNotExist) {
		c = a.defaultCloudConnection()
		e = nil
	}
	return c, e
}
func (a *App) validCloudEndpoint(endpoint string) bool {
	p, e := url.Parse(endpoint)
	if e != nil || p.User != nil || p.RawQuery != "" || p.Fragment != "" || p.Path != "/mcp" || (p.Scheme != "http" && p.Scheme != "https") || len(endpoint) > 2048 {
		return false
	}
	for _, origin := range strings.Split(a.cfg.HuaweiMCPOrigins, ",") {
		if strings.EqualFold(strings.TrimSpace(origin), p.Scheme+"://"+p.Host) {
			return true
		}
	}
	return false
}
func (a *App) cloudConfig(w http.ResponseWriter, r *http.Request, u User) {
	c, e := a.cloudConnection(u.ID)
	if e != nil {
		fail(w, 500, "无法读取华为云连接")
		return
	}
	switch r.Method {
	case "GET":
	case "PUT":
		var in struct {
			Endpoint string `json:"endpoint"`
			Token    string `json:"token"`
		}
		if !decode(w, r, &in) {
			return
		}
		in.Endpoint = strings.TrimSpace(in.Endpoint)
		in.Token = strings.TrimSpace(in.Token)
		if !a.validCloudEndpoint(in.Endpoint) || len(in.Token) > 4096 || strings.ContainsAny(in.Token, "\r\n\t ") {
			fail(w, 400, "MCP 地址必须在部署允许范围内，路径为 /mcp")
			return
		}
		if in.Token == "" && in.Endpoint == c.Endpoint {
			in.Token = c.Token
		}
		if in.Token == "" {
			fail(w, 400, "请填写 MCP 访问令牌")
			return
		}
		if in.Endpoint != c.Endpoint || in.Token != c.Token || c.Generation == "" {
			c.Generation = randomID()
		}
		c.Endpoint = in.Endpoint
		c.Token = in.Token
		e = a.store.db.Update(func(tx *recordTx) error { return a.store.put(tx, "credentials", cloudKey(u.ID), c) })
	case "DELETE":
		e = a.store.db.Update(func(tx *recordTx) error { return a.store.put(tx, "credentials", cloudKey(u.ID), cloudConnection{}) })
		c = cloudConnection{}
	default:
		fail(w, 405, "请求方法不支持")
		return
	}
	if e != nil {
		fail(w, 500, "保存连接失败")
		return
	}
	reply(w, 200, map[string]any{"configured": c.Endpoint != "", "endpoint": c.Endpoint, "hasToken": c.Token != "", "allowedOrigins": a.cfg.HuaweiMCPOrigins})
}
func (a *App) cloudTool(ctx context.Context, c cloudConnection, name string, args any, out any) error {
	if !a.validCloudEndpoint(c.Endpoint) || (name != "billing_accounts" && name != "billing_query") {
		return errors.New("华为云 MCP 连接或工具无效")
	}
	transport := a.client.Transport
	if transport == nil {
		transport = http.DefaultTransport
	}
	client := &http.Client{Transport: mcpHTTPTransport{base: transport, token: c.Token}, Timeout: 40 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("redirect refused") }}
	sdk := mcp.NewClient(&mcp.Implementation{Name: "mkdocsweb-huaweicloud", Version: "1.0.0"}, nil)
	session, e := sdk.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: c.Endpoint, HTTPClient: client, DisableStandaloneSSE: true, MaxRetries: -1}, nil)
	if e != nil {
		return errors.New("无法连接华为云 MCP，请检查服务与访问令牌")
	}
	defer session.Close()
	result, e := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
	if e != nil || result == nil || result.IsError {
		return errors.New("华为云查询失败，请核对账号配置、只读权限和服务状态")
	}
	texts := []string{}
	for _, c := range result.Content {
		if t, ok := c.(*mcp.TextContent); ok {
			texts = append(texts, t.Text)
		}
	}
	if len(texts) != 1 || len(texts[0]) > 1<<20 || json.Unmarshal([]byte(texts[0]), out) != nil {
		return errors.New("MCP 响应无效或过大")
	}
	return nil
}
func (a *App) cloudIndex(u string, c cloudConnection) ([]cloudDataset, error) {
	list := []cloudDataset{}
	e := a.store.db.View(func(tx *recordTx) error { return a.store.get(tx, "credentials", cloudDataKey(u, c, "index"), &list) })
	if errors.Is(e, os.ErrNotExist) {
		e = nil
	}
	return list, e
}
func (a *App) cloudDataset(u string, c cloudConnection, id string) (cloudDataset, error) {
	var d cloudDataset
	if !cloudID.MatchString(id) {
		return d, os.ErrNotExist
	}
	e := a.store.db.View(func(tx *recordTx) error { return a.store.get(tx, "credentials", cloudDataKey(u, c, id), &d) })
	return d, e
}
func (a *App) saveCloudDataset(u string, c cloudConnection, d cloudDataset, expected int) error {
	return a.store.db.Update(func(tx *recordTx) error {
		var current cloudConnection
		if e := a.store.get(tx, "credentials", cloudKey(u), &current); errors.Is(e, os.ErrNotExist) {
			current = a.defaultCloudConnection()
		} else if e != nil {
			return e
		}
		if current != c {
			return errConflict
		}
		var old cloudDataset
		e := a.store.get(tx, "credentials", cloudDataKey(u, c, d.ID), &old)
		if e != nil && !errors.Is(e, os.ErrNotExist) {
			return e
		}
		if e == nil && old.Count != expected {
			return errConflict
		}
		list := []cloudDataset{}
		e = a.store.get(tx, "credentials", cloudDataKey(u, c, "index"), &list)
		if e != nil && !errors.Is(e, os.ErrNotExist) {
			return e
		}
		meta := d
		meta.Rows = nil
		found := false
		for i := range list {
			if list[i].ID == d.ID {
				list[i] = meta
				found = true
			}
		}
		if !found {
			list = append(list, meta)
		}
		if e = a.store.put(tx, "credentials", cloudDataKey(u, c, d.ID), d); e != nil {
			return e
		}
		return a.store.put(tx, "credentials", cloudDataKey(u, c, "index"), list)
	})
}
func cloudMonthValid(month string) bool {
	t, e := time.Parse("2006-01", month)
	now := time.Now().In(time.FixedZone("CST", 8*3600))
	current := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	return e == nil && t.Format("2006-01") == month && !t.After(current) && !t.Before(current.AddDate(-3, 0, 0))
}
func (a *App) cloudAPI(w http.ResponseWriter, r *http.Request, u User) {
	if r.URL.Path == "/api/huaweicloud/config" {
		a.cloudConfig(w, r, u)
		return
	}
	c, e := a.cloudConnection(u.ID)
	if e != nil || c.Endpoint == "" {
		fail(w, 400, "请先配置华为云 MCP 连接")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	switch {
	case r.URL.Path == "/api/huaweicloud/accounts" && r.Method == "GET":
		var result struct {
			Accounts      []cloudAccount `json:"accounts"`
			DevkitVersion string         `json:"devkitVersion"`
		}
		if e = a.cloudTool(ctx, c, "billing_accounts", map[string]any{}, &result); e != nil {
			fail(w, 502, e.Error())
			return
		}
		reply(w, 200, result)
	case r.URL.Path == "/api/huaweicloud/datasets" && r.Method == "GET":
		list, e := a.cloudIndex(u.ID, c)
		if e != nil {
			fail(w, 500, "读取账单索引失败")
			return
		}
		reply(w, 200, map[string]any{"datasets": list})
	case r.URL.Path == "/api/huaweicloud/datasets" && r.Method == "POST":
		var in struct {
			Account string `json:"account"`
			Month   string `json:"month"`
			Kind    string `json:"kind"`
			Restart bool   `json:"restart"`
		}
		if !decode(w, r, &in) {
			return
		}
		if !cloudID.MatchString(in.Account) || !cloudMonthValid(in.Month) || cloudKinds[in.Kind] == "" {
			fail(w, 400, "账号、账期或账单类型无效，支持近三年内的月份")
			return
		}
		var accounts struct {
			Accounts []cloudAccount `json:"accounts"`
		}
		if e = a.cloudTool(ctx, c, "billing_accounts", map[string]any{}, &accounts); e != nil {
			fail(w, 502, e.Error())
			return
		}
		name := ""
		for _, v := range accounts.Accounts {
			if v.ID == in.Account {
				name = v.Name
			}
		}
		if name == "" {
			fail(w, 400, "云账号不存在，请刷新连接")
			return
		}
		list, e := a.cloudIndex(u.ID, c)
		if e != nil {
			fail(w, 500, "读取账单索引失败")
			return
		}
		for i := len(list) - 1; i >= 0; i-- {
			d := list[i]
			if d.Account == in.Account && d.Month == in.Month && d.Kind == in.Kind && !in.Restart {
				reply(w, 200, d)
				return
			}
		}
		// A refresh creates a new snapshot; an existing complete dataset remains reviewable.
		d := cloudDataset{ID: randomID(), Account: in.Account, Name: name, Month: in.Month, Kind: in.Kind, Total: -1, UpdatedAt: time.Now().UnixMilli(), Rows: []map[string]json.RawMessage{}}
		if e = a.saveCloudDataset(u.ID, c, d, 0); e != nil {
			fail(w, 409, "连接已变化，请重试")
			return
		}
		d.Rows = nil
		reply(w, 200, d)
	case r.URL.Path == "/api/huaweicloud/sync" && r.Method == "POST":
		var in struct {
			ID     string `json:"id"`
			Offset int    `json:"offset"`
		}
		if !decode(w, r, &in) {
			return
		}
		d, e := a.cloudDataset(u.ID, c, in.ID)
		if e != nil {
			fail(w, 404, "账单记录不存在")
			return
		}
		if d.Count != in.Offset {
			fail(w, 409, "同步进度已变化，请刷新后继续")
			return
		}
		if d.Complete {
			d.Rows = nil
			reply(w, 200, d)
			return
		}
		// Concurrent tabs can fetch the same page; the transaction commits it only once.
		var result struct {
			Raw   string `json:"raw"`
			Limit int    `json:"limit"`
		}
		if e = a.cloudTool(ctx, c, "billing_query", map[string]any{"account": d.Account, "kind": d.Kind, "month": d.Month, "offset": d.Count, "limit": 10}, &result); e != nil {
			fail(w, 502, e.Error())
			return
		}
		page, total, currency, e := parseCloudPage(d.Kind, result.Raw)
		if e != nil || result.Limit < 1 || result.Limit > 10 || len(page) > result.Limit {
			fail(w, 502, "账单响应不完整或格式异常，已保留同步进度")
			return
		}
		if (d.Total >= 0 && d.Total != total) || (d.Currency != "" && currency != d.Currency) || total < d.Count+len(page) || (len(page) == 0 && d.Count < total) {
			fail(w, 409, "云端账单在同步期间发生变化，请重新同步该账期")
			return
		}
		previous := d.Count
		d.Rows = append(d.Rows, page...)
		d.Count += len(page)
		d.Total = total
		d.Currency = currency
		d.Complete = d.Count == total
		d.UpdatedAt = time.Now().UnixMilli()
		raw, _ := json.Marshal(d)
		if len(raw) > 32<<20 {
			fail(w, 413, "单份账单超过 32 MiB 存储保护，请联系管理员扩展存储；进度已保留，未标为完整")
			return
		}
		if e = a.saveCloudDataset(u.ID, c, d, previous); e != nil {
			fail(w, 409, "连接或同步进度已变化，请刷新后继续")
			return
		}
		d.Rows = nil
		reply(w, 200, d)
	case r.URL.Path == "/api/huaweicloud/bills" && r.Method == "GET":
		d, e := a.cloudDataset(u.ID, c, r.URL.Query().Get("id"))
		if e != nil {
			fail(w, 404, "账单记录不存在")
			return
		}
		if r.URL.Query().Get("download") == "1" {
			w.Header().Set("Content-Disposition", `attachment; filename="bills.json"`)
			reply(w, 200, d)
			return
		}
		page, _ := strconv.Atoi(r.URL.Query().Get("page"))
		if page < 0 {
			fail(w, 400, "页码无效")
			return
		}
		if page > 1000000 {
			fail(w, 400, "页码无效")
			return
		}
		start := min(page*100, len(d.Rows))
		rows := d.Rows[start:min(start+100, len(d.Rows))]
		stats := cloudStats(d)
		d.Rows = nil
		reply(w, 200, map[string]any{"dataset": d, "rows": rows, "stats": stats})
	default:
		fail(w, 404, "接口不存在")
	}
}
func parseCloudPage(kind, raw string) ([]map[string]json.RawMessage, int, string, error) {
	var data map[string]json.RawMessage
	if len(raw) > 1<<20 || json.Unmarshal([]byte(raw), &data) != nil {
		return nil, 0, "", errors.New("invalid JSON")
	}
	if len(data["error_code"]) > 0 {
		return nil, 0, "", errors.New("API error")
	}
	field := map[string]string{"summary": "bill_sums", "details": "monthly_records", "transactions": "records", "consumption": "fee_records"}[kind]
	var rows []map[string]json.RawMessage
	var total int
	var currency string
	if field == "" || len(data[field]) == 0 || string(data[field]) == "null" || json.Unmarshal(data[field], &rows) != nil || len(data["total_count"]) == 0 || json.Unmarshal(data["total_count"], &total) != nil || total < 0 || json.Unmarshal(data["currency"], &currency) != nil || currency == "" {
		return nil, 0, "", errors.New("missing pagination or currency")
	}
	return rows, total, currency, nil
}

// Decimal amounts stay as JSON tokens until exact rational arithmetic; no float sums.
func cloudStats(d cloudDataset) map[string]any {
	groups := map[string]*big.Rat{}
	regions := map[string]*big.Rat{}
	resources := map[string]*big.Rat{}
	billTypes := map[string]*big.Rat{}
	total := new(big.Rat)
	missing := 0
	for _, row := range d.Rows {
		raw := strings.Trim(string(row["consume_amount"]), `"`)
		if !cloudAmount.MatchString(raw) {
			missing++
			continue
		}
		amount, ok := new(big.Rat).SetString(raw)
		if !ok {
			missing++
			continue
		}
		service := "未分类"
		for _, key := range []string{"service_type_name", "cloud_service_type_name", "service_type_code", "cloud_service_type"} {
			var s string
			if json.Unmarshal(row[key], &s) == nil && s != "" {
				service = s
				break
			}
		}
		// Unit 1 means yuan; unknown units must never be silently added.
		if unit := row["measure_id"]; len(unit) > 0 && string(unit) != "1" {
			missing++
			continue
		}
		if groups[service] == nil {
			groups[service] = new(big.Rat)
		}
		groups[service].Add(groups[service], amount)
		for _, dimension := range []struct {
			values map[string]*big.Rat
			keys   []string
		}{{regions, []string{"region_name", "region", "region_code"}}, {resources, []string{"res_instance_id", "resource_id"}}, {billTypes, []string{"bill_type"}}} {
			label := "未提供"
			for _, key := range dimension.keys {
				if value := row[key]; len(value) > 0 && string(value) != "null" {
					label = strings.Trim(string(value), `"`)
					break
				}
			}
			if dimension.values[label] == nil {
				dimension.values[label] = new(big.Rat)
			}
			dimension.values[label].Add(dimension.values[label], amount)
		}
		total.Add(total, amount)
	}
	type entry struct {
		Service string `json:"service"`
		Amount  string `json:"amount"`
	}
	entries := []entry{}
	for s, v := range groups {
		entries = append(entries, entry{s, v.FloatString(8)})
	}
	sort.Slice(entries, func(i, j int) bool {
		x, _ := new(big.Rat).SetString(entries[i].Amount)
		y, _ := new(big.Rat).SetString(entries[j].Amount)
		return x.Cmp(y) > 0
	})
	dimensionEntries := func(values map[string]*big.Rat) []entry {
		rows := []entry{}
		for k, v := range values {
			rows = append(rows, entry{k, v.FloatString(8)})
		}
		sort.Slice(rows, func(i, j int) bool {
			x, _ := new(big.Rat).SetString(rows[i].Amount)
			y, _ := new(big.Rat).SetString(rows[j].Amount)
			return x.Cmp(y) > 0
		})
		return rows
	}
	resourceRows := dimensionEntries(resources)
	return map[string]any{"regions": dimensionEntries(regions), "billTypes": dimensionEntries(billTypes), "topResources": resourceRows[:min(20, len(resourceRows))], "resourceGroups": len(resourceRows), "amount": total.FloatString(8), "currency": d.Currency, "missingAmounts": missing, "services": entries, "note": "consume_amount 按接口符号相加，含券及退款/调账，单位为元；不同账单口径不得相加，非最终对账金额。"}
}
func cloudContextProvider() aiContextProvider {
	return aiContextProvider{ID: "huaweicloud", Label: "华为云账单", Description: "当前管理员同步的多账号账单统计，包含账号、账期、完整性和查询时间；不会发送 AK/SK。", Available: func(_ *App, u User) bool { return u.Role == "admin" }, List: func(_ context.Context, a *App, u User) ([]aiContextItem, error) {
		c, e := a.cloudConnection(u.ID)
		if e != nil {
			return nil, e
		}
		list, e := a.cloudIndex(u.ID, c)
		items := []aiContextItem{}
		for _, d := range list {
			items = append(items, aiContextItem{ID: d.ID, Label: d.Name + " · " + d.Month + " · " + cloudKinds[d.Kind], Description: fmt.Sprintf("已获取 %d/%d 条；完整：%t", d.Count, d.Total, d.Complete)})
		}
		return items, e
	}, Read: func(_ context.Context, a *App, u User, ids []string) (string, error) {
		if u.Role != "admin" {
			return "", errors.New("没有账单读取权限")
		}
		c, e := a.cloudConnection(u.ID)
		if e != nil {
			return "", e
		}
		list, e := a.cloudIndex(u.ID, c)
		if e != nil {
			return "", e
		}
		wanted := map[string]bool{}
		for _, id := range ids {
			wanted[id] = true
		}
		var out bytes.Buffer
		for _, meta := range list {
			if len(ids) > 0 && !wanted[meta.ID] {
				continue
			}
			delete(wanted, meta.ID)
			d, e := a.cloudDataset(u.ID, c, meta.ID)
			if e != nil {
				return "", e
			}
			stats := cloudStats(d)
			raw, _ := json.Marshal(stats)
			fmt.Fprintf(&out, "\n账号：%s（%s）；账期：%s；类型：%s；查询时间：%s；已同步：%d/%d；完整：%t\n%s\n", d.Name, d.Account, d.Month, cloudKinds[d.Kind], time.UnixMilli(d.UpdatedAt).Format(time.RFC3339), d.Count, d.Total, d.Complete, raw)
			if out.Len() > maxAIContextBytes {
				return "", errors.New("账单统计过多，请选择更少账期")
			}
		}
		if len(wanted) > 0 {
			return "", errors.New("账单记录不存在或连接已变化")
		}
		out.WriteString("\n仅提供程序汇总，未提供逐条原始明细；不完整账期不得作为全量结论。不同账号/币种/账单类型不得直接累加；当月非最终对账。仅凭费用无法判断资源闲置，需监控证据。\n")
		return out.String(), nil
	}}
}
