(() => {
    "use strict";

    const API_URL = "/api/user-behavior/users";
    const intFmt = new Intl.NumberFormat("zh-CN");
    const decFmt = new Intl.NumberFormat("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
    const pctFmt = new Intl.NumberFormat("zh-CN", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
    });
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const PLATFORMS = [
        { key: "android", label: "Android", color: "#1d4ed8" },
        { key: "ios", label: "iOS", color: "#0f766e" },
        { key: "web", label: "Web", color: "#b45309" },
    ];
    const PLATFORM_BY_KEY = Object.fromEntries(PLATFORMS.map((item) => [item.key, item]));
    const METRICS = {
        order: { label: "订单量", unit: "单", field: "order_cnt", decimals: 0 },
        kwh: { label: "充电量", unit: "kWh", field: "total_kwh", decimals: 2 },
        fee: { label: "费用", unit: "元", field: "total_fee", decimals: 2 },
    };
    const ORDER_BUCKETS = [
        { id: "1", label: "1 单", min: 1, max: 1 },
        { id: "2-3", label: "2–3 单", min: 2, max: 3 },
        { id: "4-6", label: "4–6 单", min: 4, max: 6 },
        { id: "7-10", label: "7–10 单", min: 7, max: 10 },
        { id: "11-30", label: "11–30 单", min: 11, max: 30 },
        { id: "31-60", label: "31–60 单", min: 31, max: 60 },
        { id: "61-100", label: "61–100 单", min: 61, max: 100 },
        { id: "101+", label: "101 单及以上", min: 101, max: Infinity },
    ];

    const state = {
        rows: [],
        loaded: false,
        platform: "",
        platformMetric: "order",
        bucketId: "",
        search: "",
        sortField: "total_fee",
        sortDir: "desc",
        page: 1,
        pageSize: 20,
        drawerUserId: null,
        lastDrawerTrigger: null,
    };

    let platformChart = null;
    let frequencyChart = null;
    let topUsersChart = null;
    let currentBuckets = [];
    let currentTopUsers = [];
    let searchTimer = 0;
    let resizeFrame = 0;

    const $ = (id) => document.getElementById(id);

    function setText(id, text) {
        const element = $(id);
        if (element) element.textContent = text;
    }

    function toNumber(value) {
        const number = Number(value);
        return Number.isFinite(number) ? number : 0;
    }

    function formatCount(value) {
        return intFmt.format(Math.round(toNumber(value)));
    }

    function formatDecimal(value) {
        return decFmt.format(toNumber(value));
    }

    function formatMetric(value, metricKey) {
        const meta = METRICS[metricKey] || METRICS.order;
        return meta.decimals === 0 ? formatCount(value) : formatDecimal(value);
    }

    function formatPercent(ratio) {
        const number = Number(ratio);
        return Number.isFinite(number) ? `${pctFmt.format(number * 100)}%` : "--";
    }

    function escapeHtml(value) {
        return String(value ?? "").replace(/[&<>"']/g, (character) => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
        }[character]));
    }

    function platformLabel(key) {
        return PLATFORM_BY_KEY[key]?.label || key || "未知";
    }

    function platformBadge(key) {
        const safeKey = PLATFORM_BY_KEY[key] ? key : "unknown";
        return `<span class="platform-badge platform-${safeKey}">${escapeHtml(platformLabel(key))}</span>`;
    }

    function platformOrder(key) {
        const index = PLATFORMS.findIndex((item) => item.key === key);
        return index === -1 ? PLATFORMS.length : index;
    }

    function sumBy(rows, field) {
        return rows.reduce((total, row) => total + toNumber(row[field]), 0);
    }

    function getScopedRows() {
        return state.platform
            ? state.rows.filter((row) => row.platform === state.platform)
            : state.rows;
    }

    function getUserTotals(rows) {
        const totals = new Map();
        rows.forEach((row) => {
            const userId = String(row.user_id);
            let item = totals.get(userId);
            if (!item) {
                item = {
                    user_id: userId,
                    order_cnt: 0,
                    total_kwh: 0,
                    total_fee: 0,
                    platforms: new Set(),
                };
                totals.set(userId, item);
            }
            item.order_cnt += toNumber(row.order_cnt);
            item.total_kwh += toNumber(row.total_kwh);
            item.total_fee += toNumber(row.total_fee);
            item.platforms.add(row.platform);
        });
        return totals;
    }

    function compareUserIds(left, right) {
        return Number(left.user_id) - Number(right.user_id)
            || String(left.user_id).localeCompare(String(right.user_id));
    }

    function getPlatformSummary() {
        return PLATFORMS.map((platform) => {
            const rows = state.rows.filter((row) => row.platform === platform.key);
            const users = new Set(rows.map((row) => String(row.user_id))).size;
            const orders = sumBy(rows, "order_cnt");
            const kwh = sumBy(rows, "total_kwh");
            const fee = sumBy(rows, "total_fee");
            return {
                ...platform,
                users,
                orders,
                kwh,
                fee,
                avgFeePerUser: users ? fee / users : null,
            };
        });
    }

    function computeKpis(rows) {
        const totals = getUserTotals(rows);
        const users = totals.size;
        const orders = sumBy(rows, "order_cnt");
        const totalKwh = sumBy(rows, "total_kwh");
        const totalFee = sumBy(rows, "total_fee");
        const repeatUsers = Array.from(totals.values()).filter((user) => user.order_cnt > 1).length;
        return {
            users,
            orders,
            totalKwh,
            totalFee,
            repeatUsers,
            repeatRate: users ? repeatUsers / users : null,
            avgOrders: users ? orders / users : null,
            avgKwh: users ? totalKwh / users : null,
            avgFee: users ? totalFee / users : null,
            avgKwhPerOrder: orders ? totalKwh / orders : null,
        };
    }

    function getOrderBuckets(rows) {
        const userTotals = Array.from(getUserTotals(rows).values());
        return ORDER_BUCKETS.map((bucket) => {
            const members = userTotals.filter(
                (user) => user.order_cnt >= bucket.min && user.order_cnt <= bucket.max,
            );
            return {
                ...bucket,
                users: members.length,
                orders: members.reduce((total, user) => total + user.order_cnt, 0),
                fee: members.reduce((total, user) => total + user.total_fee, 0),
            };
        });
    }

    function getTopUsers(rows) {
        return Array.from(getUserTotals(rows).values())
            .sort((left, right) => right.total_fee - left.total_fee || compareUserIds(left, right))
            .slice(0, 10);
    }

    function showChartMessage(chart, message) {
        if (!chart) return;
        chart.clear();
        chart.setOption({
            title: {
                text: message,
                left: "center",
                top: "middle",
                textStyle: { color: "#64748b", fontSize: 14, fontWeight: "normal" },
            },
        });
    }

    function renderPlatformButtons() {
        document.querySelectorAll("#platform-filter [data-platform]").forEach((button) => {
            const active = button.dataset.platform === state.platform;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", active ? "true" : "false");
        });
    }

    function renderScope() {
        const allUsers = new Set(state.rows.map((row) => String(row.user_id))).size;
        const allPlatforms = new Set(state.rows.map((row) => row.platform)).size;
        setText(
            "user-heading-note",
            `${formatCount(allUsers)} 位用户 · ${formatCount(allPlatforms)} 个平台`,
        );
        const kpis = computeKpis(getScopedRows());
        const scopeLabel = state.platform ? platformLabel(state.platform) : "全部平台";
        setText("scope-scope", `当前范围：${scopeLabel} · ${formatCount(kpis.users)} 位用户`);
        setText(
            "scope-scale",
            `规模参考：${formatCount(kpis.orders)} 单 · ${formatDecimal(kpis.totalKwh)} kWh · ${formatDecimal(kpis.totalFee)} 元`,
        );
        setText("kpi-user-cnt", formatCount(kpis.users));
        setText("kpi-repeat-rate", kpis.repeatRate === null ? "--" : formatDecimal(kpis.repeatRate * 100));
        setText("kpi-avg-orders", kpis.avgOrders === null ? "--" : formatDecimal(kpis.avgOrders));
        setText("kpi-avg-kwh-per-user", kpis.avgKwh === null ? "--" : formatDecimal(kpis.avgKwh));
        setText("kpi-avg-fee", kpis.avgFee === null ? "--" : formatDecimal(kpis.avgFee));
        setText(
            "kpi-avg-kwh-per-order",
            kpis.avgKwhPerOrder === null ? "--" : formatDecimal(kpis.avgKwhPerOrder),
        );
    }

    function renderPlatformSummary() {
        const body = $("platform-summary-body");
        if (!body) return;
        if (!state.rows.length) {
            body.innerHTML = '<tr><td colspan="6" class="table-status">暂无用户行为数据</td></tr>';
            return;
        }
        body.innerHTML = getPlatformSummary().map((item) => {
            const selected = state.platform === item.key ? " is-selected" : "";
            return `<tr class="${selected}">
                <td>${platformBadge(item.key)}</td>
                <td>${formatCount(item.users)}</td>
                <td>${formatCount(item.orders)}</td>
                <td>${formatDecimal(item.kwh)}</td>
                <td>${formatDecimal(item.fee)}</td>
                <td>${item.avgFeePerUser === null ? "--" : formatDecimal(item.avgFeePerUser)}</td>
            </tr>`;
        }).join("");
    }

    function renderPlatformChart() {
        if (!platformChart) return;
        if (!state.rows.length) {
            showChartMessage(platformChart, "暂无用户行为数据");
            return;
        }

        const metricKey = state.platformMetric;
        const meta = METRICS[metricKey];
        const summary = getPlatformSummary();
        const total = summary.reduce((sum, item) => sum + toNumber(item[metricKey === "order" ? "orders" : metricKey === "kwh" ? "kwh" : "fee"]), 0);
        const data = summary.map((item) => {
            const value = metricKey === "order" ? item.orders : metricKey === "kwh" ? item.kwh : item.fee;
            const selected = !state.platform || state.platform === item.key;
            return {
                value,
                itemStyle: {
                    color: item.color,
                    opacity: selected ? 1 : 0.32,
                    borderRadius: [0, 6, 6, 0],
                },
            };
        });

        platformChart.setOption({
            animationDuration: 350,
            tooltip: {
                trigger: "axis",
                confine: true,
                axisPointer: { type: "shadow" },
                formatter: (params) => {
                    const index = params[0]?.dataIndex;
                    const item = summary[index];
                    if (!item) return "";
                    const value = metricKey === "order" ? item.orders : metricKey === "kwh" ? item.kwh : item.fee;
                    return `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(item.label)}</div>`
                        + `${meta.label}：${formatMetric(value, metricKey)} ${escapeHtml(meta.unit)}<br>`
                        + `占全部平台：${formatPercent(total > 0 ? value / total : 0)}`;
                },
            },
            grid: { left: 12, right: 72, top: 8, bottom: 8, containLabel: true },
            xAxis: {
                type: "value",
                name: meta.unit,
                nameTextStyle: { color: "#64748b" },
                axisLabel: {
                    color: "#64748b",
                    formatter: (value) => formatMetric(value, metricKey),
                },
                splitLine: { lineStyle: { color: "#edf2f7" } },
            },
            yAxis: {
                type: "category",
                inverse: true,
                data: summary.map((item) => item.label),
                axisTick: { show: false },
                axisLine: { lineStyle: { color: "#dbe4ef" } },
                axisLabel: { color: "#475569", fontSize: 13 },
            },
            series: [{
                name: meta.label,
                type: "bar",
                barMaxWidth: 24,
                cursor: "pointer",
                data,
                label: {
                    show: true,
                    position: "right",
                    color: "#334155",
                    fontSize: 12,
                    formatter: (params) => {
                        const item = summary[params.dataIndex];
                        const value = metricKey === "order" ? item.orders : metricKey === "kwh" ? item.kwh : item.fee;
                        return formatPercent(total > 0 ? value / total : 0);
                    },
                },
            }],
        }, true);
    }

    function renderFrequencyChart() {
        if (!frequencyChart) return;
        const rows = getScopedRows();
        if (!rows.length) {
            currentBuckets = getOrderBuckets([]);
            setText("repeat-rate-hint", "暂无用户");
            showChartMessage(frequencyChart, "当前范围暂无用户数据");
            return;
        }

        currentBuckets = getOrderBuckets(rows);
        const userTotals = Array.from(getUserTotals(rows).values());
        const totalUsers = userTotals.length;
        const repeatUsers = userTotals.filter((user) => user.order_cnt > 1).length;
        setText(
            "repeat-rate-hint",
            `复购用户 ${formatCount(repeatUsers)} 人 · ${formatPercent(totalUsers ? repeatUsers / totalUsers : 0)}`,
        );

        frequencyChart.setOption({
            animationDuration: 350,
            tooltip: {
                trigger: "axis",
                confine: true,
                axisPointer: { type: "shadow" },
                formatter: (params) => {
                    const index = params[0]?.dataIndex;
                    const bucket = currentBuckets[index];
                    if (!bucket) return "";
                    return `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(bucket.label)}</div>`
                        + `用户数：${formatCount(bucket.users)} 人<br>`
                        + `占当前范围：${formatPercent(totalUsers ? bucket.users / totalUsers : 0)}<br>`
                        + `订单合计：${formatCount(bucket.orders)} 单<br>`
                        + `费用合计：${formatDecimal(bucket.fee)} 元`;
                },
            },
            grid: { left: 12, right: 18, top: 34, bottom: 8, containLabel: true },
            xAxis: {
                type: "category",
                data: currentBuckets.map((bucket) => bucket.label),
                axisTick: { show: false },
                axisLine: { lineStyle: { color: "#dbe4ef" } },
                axisLabel: { color: "#475569", fontSize: 11, interval: 0 },
            },
            yAxis: {
                type: "value",
                name: "用户数",
                minInterval: 1,
                nameTextStyle: { color: "#64748b" },
                axisLabel: { color: "#64748b" },
                splitLine: { lineStyle: { color: "#edf2f7" } },
            },
            series: [{
                name: "用户数",
                type: "bar",
                barMaxWidth: 40,
                cursor: "pointer",
                data: currentBuckets.map((bucket) => {
                    const selected = state.bucketId ? state.bucketId === bucket.id : true;
                    return {
                        value: bucket.users,
                        itemStyle: {
                            color: state.bucketId === bucket.id ? "#1d4ed8" : "#60a5fa",
                            opacity: selected ? 1 : 0.38,
                            borderRadius: [6, 6, 0, 0],
                        },
                    };
                }),
                label: {
                    show: true,
                    position: "top",
                    color: "#334155",
                    fontSize: 12,
                    formatter: (params) => formatCount(params.value),
                },
            }],
        }, true);
    }

    function renderTopUsersChart() {
        if (!topUsersChart) return;
        const rows = getScopedRows();
        currentTopUsers = getTopUsers(rows);
        if (!state.rows.length) {
            showChartMessage(topUsersChart, "暂无用户行为数据");
            return;
        }
        if (!currentTopUsers.length) {
            showChartMessage(topUsersChart, "当前范围暂无用户数据");
            return;
        }

        topUsersChart.setOption({
            animationDuration: 350,
            tooltip: {
                trigger: "item",
                confine: true,
                formatter: (params) => {
                    const user = currentTopUsers[params.dataIndex];
                    if (!user) return "";
                    const platforms = Array.from(user.platforms).sort(
                        (left, right) => platformOrder(left) - platformOrder(right),
                    ).map(platformLabel).join("、");
                    return `<div style="font-weight:600;margin-bottom:4px">用户 ${escapeHtml(user.user_id)}</div>`
                        + `总费用：${formatDecimal(user.total_fee)} 元<br>`
                        + `订单数：${formatCount(user.order_cnt)} 单<br>`
                        + `总充电量：${formatDecimal(user.total_kwh)} kWh<br>`
                        + `使用平台：${escapeHtml(platforms)}`;
                },
            },
            grid: { left: 12, right: 92, top: 10, bottom: 10, containLabel: true },
            xAxis: {
                type: "value",
                name: "元",
                nameTextStyle: { color: "#64748b" },
                axisLabel: { color: "#64748b", formatter: (value) => formatDecimal(value) },
                splitLine: { lineStyle: { color: "#edf2f7" } },
            },
            yAxis: {
                type: "category",
                inverse: true,
                data: currentTopUsers.map((user) => `用户 ${user.user_id}`),
                axisTick: { show: false },
                axisLine: { lineStyle: { color: "#dbe4ef" } },
                axisLabel: { color: "#475569", fontSize: 12, width: 118, overflow: "truncate" },
            },
            series: [{
                name: "总费用",
                type: "bar",
                barMaxWidth: 18,
                cursor: "pointer",
                itemStyle: {
                    color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [
                        { offset: 0, color: "#60a5fa" },
                        { offset: 1, color: "#1d4ed8" },
                    ]),
                    borderRadius: [0, 5, 5, 0],
                },
                data: currentTopUsers.map((user) => user.total_fee),
                label: {
                    show: true,
                    position: "right",
                    color: "#334155",
                    fontSize: 12,
                    formatter: (params) => formatDecimal(params.value),
                },
            }],
        }, true);
    }

    function getActiveFilters() {
        const filters = [];
        if (state.platform) {
            filters.push({ key: "platform", label: "平台", value: platformLabel(state.platform) });
        }
        if (state.bucketId) {
            const bucket = ORDER_BUCKETS.find((item) => item.id === state.bucketId);
            filters.push({ key: "bucket", label: "订单频次", value: bucket?.label || state.bucketId });
        }
        const search = state.search.trim();
        if (search) filters.push({ key: "search", label: "用户 ID", value: search });
        return filters;
    }

    function hasActiveFilters() {
        return Boolean(state.platform || state.bucketId || state.search.trim());
    }

    function renderActiveFilters() {
        const container = $("active-filters");
        const clearButton = $("user-clear-filters");
        const resetButton = $("user-reset-filters");
        const filters = getActiveFilters();
        if (clearButton) clearButton.disabled = filters.length === 0;
        if (resetButton) resetButton.disabled = filters.length === 0;
        if (!container) return;
        if (!filters.length) {
            container.hidden = true;
            container.innerHTML = "";
            return;
        }
        container.hidden = false;
        container.innerHTML = '<span class="active-filters-label">当前筛选</span>'
            + filters.map((filter) => `<span class="filter-chip">${escapeHtml(filter.label)}：${escapeHtml(filter.value)}`
                + `<button type="button" data-clear-filter="${filter.key}" aria-label="移除筛选：${escapeHtml(filter.label)} ${escapeHtml(filter.value)}">×</button>`
                + "</span>").join("");
    }

    function getFilteredTableRows() {
        let rows = getScopedRows();
        if (state.bucketId) {
            const bucket = ORDER_BUCKETS.find((item) => item.id === state.bucketId);
            if (bucket) {
                const userIds = new Set(
                    Array.from(getUserTotals(rows).values())
                        .filter((user) => user.order_cnt >= bucket.min && user.order_cnt <= bucket.max)
                        .map((user) => user.user_id),
                );
                rows = rows.filter((row) => userIds.has(String(row.user_id)));
            }
        }

        const search = state.search.trim();
        if (search) {
            rows = rows.filter((row) => String(row.user_id).includes(search));
        }

        const direction = state.sortDir === "asc" ? 1 : -1;
        const field = state.sortField;
        return rows.slice().sort((left, right) => {
            const leftValue = toNumber(left[field]);
            const rightValue = toNumber(right[field]);
            if (leftValue !== rightValue) return (leftValue - rightValue) * direction;
            return Number(left.user_id) - Number(right.user_id)
                || platformOrder(left.platform) - platformOrder(right.platform);
        });
    }

    function getPageItems(current, total) {
        if (total <= 7) {
            return Array.from({ length: total }, (_, index) => index + 1);
        }
        if (current <= 4) return [1, 2, 3, 4, 5, "…", total];
        if (current >= total - 3) return [1, "…", total - 4, total - 3, total - 2, total - 1, total];
        return [1, "…", current - 1, current, current + 1, "…", total];
    }

    function renderPagination(totalPages) {
        const previous = $("user-prev-page");
        const next = $("user-next-page");
        const pages = $("user-pagination-pages");
        if (previous) previous.disabled = state.page <= 1;
        if (next) next.disabled = state.page >= totalPages;
        if (pages) {
            pages.innerHTML = getPageItems(state.page, totalPages).map((item) => {
                if (item === "…") return '<span class="pagination-ellipsis" aria-hidden="true">…</span>';
                const active = item === state.page;
                return `<button type="button" class="${active ? "is-active" : ""}" data-page="${item}"`
                    + `${active ? ' aria-current="page"' : ""}>${item}</button>`;
            }).join("");
        }
        setText("user-table-meta", `第 ${formatCount(state.page)} / ${formatCount(totalPages)} 页`);
    }

    function renderUserTable() {
        const body = $("user-table-body");
        if (!body) return;
        const filteredRows = getFilteredTableRows();
        const totalPages = Math.max(1, Math.ceil(filteredRows.length / state.pageSize));
        state.page = Math.min(Math.max(1, state.page), totalPages);
        const start = (state.page - 1) * state.pageSize;
        const rows = filteredRows.slice(start, start + state.pageSize);

        setText(
            "user-result-count",
            `${hasActiveFilters() ? "筛选后 " : "共 "}${formatCount(filteredRows.length)} 条记录`,
        );
        renderPagination(totalPages);

        if (!rows.length) {
            body.innerHTML = `<tr><td colspan="9" class="table-status">${hasActiveFilters() ? "没有符合当前筛选条件的用户" : "暂无用户行为数据"}</td></tr>`;
            return;
        }

        body.innerHTML = rows.map((row) => `<tr>
            <td><span class="cell-id">${escapeHtml(row.user_id)}</span></td>
            <td>${platformBadge(row.platform)}</td>
            <td>${formatCount(row.order_cnt)}</td>
            <td>${formatDecimal(row.total_kwh)}</td>
            <td>${formatDecimal(row.total_fee)}</td>
            <td>${formatDecimal(row.avg_fee)}</td>
            <td>${formatDecimal(row.avg_kwh)}</td>
            <td>${formatCount(row.active_days)}</td>
            <td><button type="button" class="link-button" data-view-user="${escapeHtml(row.user_id)}">查看</button></td>
        </tr>`).join("");
    }

    function renderDashboard() {
        renderPlatformButtons();
        renderScope();
        renderPlatformSummary();
        renderPlatformChart();
        renderFrequencyChart();
        renderTopUsersChart();
        renderActiveFilters();
        renderUserTable();
        syncControls();
    }

    function syncControls() {
        const search = $("user-search");
        const frequency = $("user-frequency-filter");
        const sort = $("user-sort");
        const pageSize = $("user-page-size");
        const direction = $("user-sort-direction");
        if (search) search.value = state.search;
        if (frequency) frequency.value = state.bucketId;
        if (sort) sort.value = state.sortField;
        if (pageSize) pageSize.value = String(state.pageSize);
        if (direction) {
            const descending = state.sortDir === "desc";
            direction.textContent = descending ? "降序 ↓" : "升序 ↑";
            direction.setAttribute("aria-label", `切换排序方向，当前${descending ? "降序" : "升序"}`);
        }
    }

    function applyPlatform(platform) {
        state.platform = platform;
        state.bucketId = "";
        state.page = 1;
        renderDashboard();
    }

    function togglePlatform(platform) {
        if (!platform) {
            applyPlatform("");
            return;
        }
        applyPlatform(state.platform === platform ? "" : platform);
    }

    function applyBucket(bucketId) {
        state.bucketId = bucketId;
        state.page = 1;
        syncControls();
        renderFrequencyChart();
        renderActiveFilters();
        renderUserTable();
    }

    function populateFrequencyOptions() {
        const select = $("user-frequency-filter");
        if (!select) return;
        select.innerHTML = '<option value="">全部频次</option>'
            + ORDER_BUCKETS.map((bucket) => `<option value="${bucket.id}">${escapeHtml(bucket.label)}</option>`).join("");
    }

    function openUserDrawer(userId, trigger) {
        const userIdString = String(userId);
        const rows = state.rows.filter((row) => String(row.user_id) === userIdString);
        if (!rows.length) return;

        const totals = getUserTotals(rows).get(userIdString);
        const platforms = Array.from(totals.platforms).sort(
            (left, right) => platformOrder(left) - platformOrder(right),
        );
        state.drawerUserId = userIdString;
        state.lastDrawerTrigger = trigger || $("top-users-chart") || document.activeElement;

        setText("user-drawer-title", `用户 ${userIdString}`);
        setText(
            "user-drawer-subtitle",
            `使用平台：${platforms.map(platformLabel).join("、") || "未知"}`,
        );
        const metrics = $("user-detail-metrics");
        if (metrics) {
            metrics.innerHTML = `
                <div class="user-detail-metric"><span>总订单数</span><strong>${formatCount(totals.order_cnt)}<small>单</small></strong></div>
                <div class="user-detail-metric"><span>总充电量</span><strong>${formatDecimal(totals.total_kwh)}<small>kWh</small></strong></div>
                <div class="user-detail-metric"><span>总费用</span><strong>${formatDecimal(totals.total_fee)}<small>元</small></strong></div>
                <div class="user-detail-metric"><span>使用平台</span><strong>${formatCount(platforms.length)}<small>个</small></strong></div>`;
        }

        const platformRows = rows.slice().sort(
            (left, right) => platformOrder(left.platform) - platformOrder(right.platform),
        );
        const platformBody = $("user-detail-platforms-body");
        if (platformBody) {
            platformBody.innerHTML = platformRows.map((row) => `<tr>
                <td>${platformBadge(row.platform)}</td>
                <td>${formatCount(row.order_cnt)}</td>
                <td>${formatDecimal(row.total_kwh)}</td>
                <td>${formatDecimal(row.total_fee)}</td>
                <td>${formatDecimal(row.avg_fee)}</td>
                <td>${formatCount(row.active_days)}</td>
            </tr>`).join("");
        }

        const drawer = $("user-drawer");
        const backdrop = $("user-drawer-backdrop");
        if (backdrop) backdrop.hidden = false;
        if (drawer) drawer.hidden = false;
        document.body.classList.add("drawer-open");
        $("user-drawer-close")?.focus();
    }

    function closeUserDrawer(restoreFocus = true) {
        const drawer = $("user-drawer");
        const backdrop = $("user-drawer-backdrop");
        if (!drawer || drawer.hidden) return;
        const trigger = state.lastDrawerTrigger;
        state.drawerUserId = null;
        state.lastDrawerTrigger = null;
        drawer.hidden = true;
        if (backdrop) backdrop.hidden = true;
        document.body.classList.remove("drawer-open");
        if (restoreFocus && trigger && document.contains(trigger) && typeof trigger.focus === "function") {
            trigger.focus();
        }
    }

    function viewCurrentUserInTable() {
        const userId = state.drawerUserId;
        if (!userId) return;
        closeUserDrawer(false);
        state.platform = "";
        state.bucketId = "";
        state.search = userId;
        state.page = 1;
        renderDashboard();
        const section = $("user-list-section");
        if (section) {
            section.scrollIntoView({
                behavior: reducedMotion.matches ? "auto" : "smooth",
                block: "start",
            });
        }
        window.setTimeout(() => {
            $("user-search")?.focus({ preventScroll: true });
        }, 300);
    }

    function clearAllFilters() {
        state.platform = "";
        state.bucketId = "";
        state.search = "";
        state.page = 1;
        renderDashboard();
    }

    function handleDrawerKeydown(event) {
        if (!state.drawerUserId) return;
        if (event.key === "Escape") {
            event.preventDefault();
            closeUserDrawer();
            return;
        }
        if (event.key !== "Tab") return;

        const drawer = $("user-drawer");
        if (!drawer) return;
        const focusable = Array.from(drawer.querySelectorAll(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        )).filter((element) => element.getClientRects().length > 0);
        if (!focusable.length) {
            event.preventDefault();
            drawer.focus();
            return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && (document.activeElement === first || !drawer.contains(document.activeElement))) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !drawer.contains(document.activeElement))) {
            event.preventDefault();
            first.focus();
        }
    }

    function bindEvents() {
        $("platform-filter")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-platform]");
            if (!button) return;
            togglePlatform(button.dataset.platform || "");
        });

        document.querySelectorAll("#platform-metric [data-platform-metric]").forEach((button) => {
            button.addEventListener("click", () => {
                const metricKey = button.dataset.platformMetric;
                if (!METRICS[metricKey]) return;
                state.platformMetric = metricKey;
                document.querySelectorAll("#platform-metric [data-platform-metric]").forEach((other) => {
                    const active = other.dataset.platformMetric === metricKey;
                    other.classList.toggle("active", active);
                    other.setAttribute("aria-pressed", active ? "true" : "false");
                });
                renderPlatformChart();
            });
        });

        $("user-search")?.addEventListener("input", (event) => {
            state.search = event.target.value.trim();
            state.page = 1;
            window.clearTimeout(searchTimer);
            searchTimer = window.setTimeout(() => {
                renderActiveFilters();
                renderUserTable();
            }, 180);
        });

        $("user-frequency-filter")?.addEventListener("change", (event) => {
            applyBucket(event.target.value);
        });

        $("user-sort")?.addEventListener("change", (event) => {
            state.sortField = event.target.value;
            state.page = 1;
            renderUserTable();
        });

        $("user-sort-direction")?.addEventListener("click", () => {
            state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
            state.page = 1;
            syncControls();
            renderUserTable();
        });

        $("user-page-size")?.addEventListener("change", (event) => {
            const size = Number(event.target.value);
            if (![10, 20, 50].includes(size)) return;
            state.pageSize = size;
            state.page = 1;
            renderUserTable();
        });

        $("user-clear-filters")?.addEventListener("click", clearAllFilters);
        $("user-reset-filters")?.addEventListener("click", clearAllFilters);

        $("active-filters")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-clear-filter]");
            if (!button) return;
            const key = button.dataset.clearFilter;
            if (key === "platform") applyPlatform("");
            else if (key === "bucket") applyBucket("");
            else if (key === "search") {
                state.search = "";
                state.page = 1;
                syncControls();
                renderActiveFilters();
                renderUserTable();
                $("user-search")?.focus();
            }
        });

        $("user-table-body")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-view-user]");
            if (!button) return;
            openUserDrawer(button.dataset.viewUser, button);
        });

        $("user-prev-page")?.addEventListener("click", () => {
            if (state.page <= 1) return;
            state.page -= 1;
            renderUserTable();
        });

        $("user-next-page")?.addEventListener("click", () => {
            state.page += 1;
            renderUserTable();
        });

        $("user-pagination-pages")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-page]");
            if (!button) return;
            state.page = Number(button.dataset.page);
            renderUserTable();
        });

        $("user-drawer-backdrop")?.addEventListener("click", () => closeUserDrawer());
        $("user-drawer-close")?.addEventListener("click", () => closeUserDrawer());
        $("user-detail-view-btn")?.addEventListener("click", viewCurrentUserInTable);
        document.addEventListener("keydown", handleDrawerKeydown);

        window.addEventListener("resize", () => {
            if (resizeFrame) window.cancelAnimationFrame(resizeFrame);
            resizeFrame = window.requestAnimationFrame(() => {
                resizeFrame = 0;
                [platformChart, frequencyChart, topUsersChart].forEach((chart) => {
                    if (chart) chart.resize();
                });
            });
        });
    }

    function initCharts() {
        if (!window.echarts) {
            ["platform-chart", "frequency-chart", "top-users-chart"].forEach((id) => {
                const element = $(id);
                if (!element) return;
                element.classList.add("chart-error");
                element.textContent = "ECharts 未加载，请检查 static/js/echarts.min.js。";
            });
            return;
        }

        platformChart = window.echarts.init($("platform-chart"));
        frequencyChart = window.echarts.init($("frequency-chart"));
        topUsersChart = window.echarts.init($("top-users-chart"));

        platformChart.on("click", (params) => {
            const platform = PLATFORMS[params.dataIndex]?.key;
            if (platform) togglePlatform(platform);
        });
        frequencyChart.on("click", (params) => {
            const bucket = currentBuckets[params.dataIndex];
            if (bucket) applyBucket(state.bucketId === bucket.id ? "" : bucket.id);
        });
        topUsersChart.on("click", (params) => {
            const user = currentTopUsers[params.dataIndex];
            if (user) openUserDrawer(user.user_id, $("top-users-chart"));
        });

        showChartMessage(platformChart, "正在加载用户行为数据...");
        showChartMessage(frequencyChart, "正在加载用户行为数据...");
        showChartMessage(topUsersChart, "正在加载用户行为数据...");
    }

    async function fetchJSON(url) {
        const response = await fetch(url, { headers: { Accept: "application/json" } });
        if (!response.ok) {
            let detail = "";
            try {
                const body = await response.json();
                detail = body.error || "";
            } catch (error) {
                detail = "";
            }
            throw new Error(detail || `请求失败（${response.status}）`);
        }
        return response.json();
    }

    function showLoadError(error) {
        const errorBox = $("user-load-error");
        if (errorBox) {
            errorBox.hidden = false;
            errorBox.textContent = "用户行为数据加载失败，请确认 charger_ads.ads_user_behavior 已有数据后刷新重试。";
        }
        setText("user-heading-note", "加载失败");
        setText("scope-scope", "当前范围：加载失败");
        setText("scope-scale", "规模参考：--");
        ["kpi-user-cnt", "kpi-repeat-rate", "kpi-avg-orders", "kpi-avg-kwh-per-user", "kpi-avg-fee", "kpi-avg-kwh-per-order"]
            .forEach((id) => setText(id, "--"));
        setText("repeat-rate-hint", "--");
        setText("user-result-count", "加载失败");
        setText("user-table-meta", "加载失败");
        showChartMessage(platformChart, "平台数据加载失败，请稍后重试");
        showChartMessage(frequencyChart, "频次数据加载失败，请稍后重试");
        showChartMessage(topUsersChart, "用户排行加载失败，请稍后重试");
        const platformBody = $("platform-summary-body");
        if (platformBody) {
            platformBody.innerHTML = '<tr><td colspan="6" class="table-status table-status-error">平台汇总加载失败</td></tr>';
        }
        const tableBody = $("user-table-body");
        if (tableBody) {
            tableBody.innerHTML = '<tr><td colspan="9" class="table-status table-status-error">用户明细加载失败</td></tr>';
        }
        const clearButton = $("user-clear-filters");
        if (clearButton) clearButton.disabled = true;
        const resetButton = $("user-reset-filters");
        if (resetButton) resetButton.disabled = true;
        console.error("用户行为数据加载失败：", error);
    }

    async function loadData() {
        try {
            const payload = await fetchJSON(API_URL);
            state.rows = Array.isArray(payload.rows) ? payload.rows : [];
            state.loaded = true;
            renderDashboard();
        } catch (error) {
            state.loaded = true;
            state.rows = [];
            showLoadError(error);
        }
    }

    function init() {
        populateFrequencyOptions();
        syncControls();
        bindEvents();
        initCharts();
        loadData();
    }

    document.addEventListener("DOMContentLoaded", init);
})();
