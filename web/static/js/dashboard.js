(() => {
    "use strict";

    const API_BASE = "/api/station-operation";
    const intFmt = new Intl.NumberFormat("zh-CN");
    const decFmt = new Intl.NumberFormat("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });

    const state = {
        top10Metric: "kwh",
        rankingSort: "kwh",
        top10Request: 0,
        rankingRequest: 0,
    };

    let top10Chart = null;
    let districtChart = null;

    const METRIC_INFO = {
        kwh: { label: "总充电量", unit: "kWh", start: "#3b82f6", end: "#06b6d4" },
        fee: { label: "总费用", unit: "元", start: "#8b5cf6", end: "#ec4899" },
        order: { label: "订单数", unit: "单", start: "#f59e0b", end: "#f97316" },
    };

    const $ = (id) => document.getElementById(id);

    function setText(id, text) {
        const element = $(id);
        if (element) element.textContent = text;
    }

    function formatCount(value) {
        const number = Number(value);
        return Number.isFinite(number) ? intFmt.format(number) : "--";
    }

    function formatDecimal(value) {
        const number = Number(value);
        return Number.isFinite(number) ? decFmt.format(number) : "--";
    }

    function formatMetric(value, metric) {
        return metric === "order" ? formatCount(value) : formatDecimal(value);
    }

    function formatAxisValue(value) {
        return Number.isInteger(value) ? intFmt.format(value) : decFmt.format(value);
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

    async function loadKpi() {
        try {
            const data = await fetchJSON(`${API_BASE}/kpi`);
            setText("kpi-station-cnt", formatCount(data.station_cnt));
            setText("kpi-order-cnt", formatCount(data.order_cnt));
            setText("kpi-total-kwh", formatDecimal(data.total_kwh));
            setText("kpi-total-fee", formatDecimal(data.total_fee));
            setText("kpi-avg-kwh", formatDecimal(data.avg_kwh));
        } catch (error) {
            ["kpi-station-cnt", "kpi-order-cnt", "kpi-total-kwh", "kpi-total-fee", "kpi-avg-kwh"]
                .forEach((id) => setText(id, "加载失败"));
            console.error("KPI 加载失败：", error);
        }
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

    function initCharts() {
        if (!window.echarts) {
            ["top10-chart", "district-chart"].forEach((id) => {
                const element = $(id);
                if (element) {
                    element.classList.add("chart-error");
                    element.textContent = "ECharts 未加载，请将真实的 echarts.min.js 放入 static/js。";
                }
            });
            return;
        }
        top10Chart = echarts.init($("top10-chart"));
        districtChart = echarts.init($("district-chart"));
        window.addEventListener("resize", () => {
            if (top10Chart) top10Chart.resize();
            if (districtChart) districtChart.resize();
        });
    }

    function renderTop10(rows) {
        if (!top10Chart) return;
        if (!rows.length) {
            showChartMessage(top10Chart, "暂无 Top10 数据");
            return;
        }

        const metric = state.top10Metric;
        const meta = METRIC_INFO[metric];

        top10Chart.setOption({
            animationDuration: 500,
            tooltip: {
                trigger: "axis",
                axisPointer: { type: "shadow" },
                formatter: (params) => {
                    const index = params[0].dataIndex;
                    const row = rows[index];
                    return `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(row.station_name)}</div>`
                        + `行政区：${escapeHtml(row.district || "未知")}<br>`
                        + `${meta.label}：${formatMetric(row.metric_value, metric)} ${meta.unit}<br>`
                        + `订单数：${formatCount(row.order_cnt)} 单<br>`
                        + `${meta.label}排名：第 ${formatCount(row.metric_rank)} 名`;
                },
            },
            grid: { left: 16, right: 74, top: 16, bottom: 10, containLabel: true },
            xAxis: {
                type: "value",
                name: meta.unit,
                nameTextStyle: { color: "#64748b", padding: [0, 0, 0, 0] },
                axisLabel: { color: "#64748b", formatter: formatAxisValue },
                splitLine: { lineStyle: { color: "#edf2f7" } },
            },
            yAxis: {
                type: "category",
                inverse: true,
                data: rows.map((row) => row.station_name),
                axisTick: { show: false },
                axisLine: { lineStyle: { color: "#dbe4ef" } },
                axisLabel: { color: "#475569", fontSize: 12, width: 176, overflow: "truncate" },
            },
            series: [{
                type: "bar",
                data: rows.map((row) => row.metric_value),
                barMaxWidth: 22,
                itemStyle: {
                    borderRadius: [0, 6, 6, 0],
                    color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [
                        { offset: 0, color: meta.start },
                        { offset: 1, color: meta.end },
                    ]),
                },
                label: {
                    show: true,
                    position: "right",
                    color: "#334155",
                    fontSize: 12,
                    formatter: (params) => formatMetric(params.value, metric),
                },
            }],
        }, true);
    }

    async function loadTop10(metric) {
        state.top10Metric = metric;
        document.querySelectorAll("#top10-metric .metric-btn").forEach((button) => {
            const active = button.dataset.metric === metric;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", active ? "true" : "false");
        });

        if (!top10Chart) return;
        const requestId = ++state.top10Request;
        top10Chart.showLoading("default", { text: "加载中..." });
        try {
            const rows = await fetchJSON(`${API_BASE}/top10?metric=${encodeURIComponent(metric)}`);
            if (requestId !== state.top10Request) return;
            renderTop10(rows);
        } catch (error) {
            if (requestId === state.top10Request) {
                showChartMessage(top10Chart, "Top10 数据加载失败，请稍后重试");
            }
            console.error("Top10 加载失败：", error);
        } finally {
            if (requestId === state.top10Request) top10Chart.hideLoading();
        }
    }

    function renderDistrict(rows) {
        if (!districtChart) return;
        if (!rows.length) {
            showChartMessage(districtChart, "暂无区域数据");
            return;
        }

        districtChart.setOption({
            animationDuration: 500,
            tooltip: {
                trigger: "axis",
                axisPointer: { type: "shadow" },
                formatter: (params) => {
                    const row = rows[params[0].dataIndex];
                    return `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(row.district || "未知")}</div>`
                        + `站点数：${formatCount(row.station_cnt)} 个<br>`
                        + `订单数：${formatCount(row.order_cnt)} 单<br>`
                        + `总充电量：${formatDecimal(row.total_kwh)} kWh<br>`
                        + `总费用：${formatDecimal(row.total_fee)} 元<br>`
                        + `平均单次电量：${formatDecimal(row.avg_kwh)} kWh`;
                },
            },
            grid: { left: 18, right: 20, top: 32, bottom: 12, containLabel: true },
            xAxis: {
                type: "category",
                data: rows.map((row) => row.district || "未知"),
                axisTick: { show: false },
                axisLine: { lineStyle: { color: "#dbe4ef" } },
                axisLabel: { color: "#475569", fontSize: 12, interval: 0 },
            },
            yAxis: {
                type: "value",
                name: "kWh",
                nameTextStyle: { color: "#64748b" },
                axisLabel: { color: "#64748b", formatter: formatAxisValue },
                splitLine: { lineStyle: { color: "#edf2f7" } },
            },
            series: [{
                type: "bar",
                data: rows.map((row) => row.total_kwh),
                barMaxWidth: 38,
                itemStyle: {
                    borderRadius: [7, 7, 0, 0],
                    color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                        { offset: 0, color: "#2563eb" },
                        { offset: 1, color: "#60a5fa" },
                    ]),
                },
                label: {
                    show: true,
                    position: "top",
                    color: "#334155",
                    fontSize: 12,
                    formatter: (params) => formatDecimal(params.value),
                },
            }],
        }, true);
    }

    async function loadDistrict() {
        if (!districtChart) return;
        districtChart.showLoading("default", { text: "加载中..." });
        try {
            const rows = await fetchJSON(`${API_BASE}/district`);
            renderDistrict(rows);
        } catch (error) {
            showChartMessage(districtChart, "区域对比数据加载失败，请稍后重试");
            console.error("区域对比加载失败：", error);
        } finally {
            districtChart.hideLoading();
        }
    }

    function makeTextCell(value) {
        const cell = document.createElement("td");
        cell.textContent = value === null || value === undefined || value === "" ? "--" : String(value);
        return cell;
    }

    function makeRankCell(value) {
        const cell = document.createElement("td");
        const badge = document.createElement("span");
        const number = Number(value);
        badge.className = "rank-pill";
        if (Number.isFinite(number) && number >= 1 && number <= 3) {
            badge.classList.add(`rank-${number}`);
        }
        badge.textContent = Number.isFinite(number) ? String(number) : "--";
        cell.appendChild(badge);
        return cell;
    }

    function showTableMessage(message, isError = false) {
        const tbody = $("ranking-body");
        if (!tbody) return;
        tbody.innerHTML = "";
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 10;
        cell.className = isError ? "table-status table-status-error" : "table-status";
        cell.textContent = message;
        row.appendChild(cell);
        tbody.appendChild(row);
    }

    function renderRanking(rows) {
        if (!rows.length) {
            showTableMessage("暂无排行数据");
            return;
        }

        const tbody = $("ranking-body");
        const fragment = document.createDocumentFragment();
        rows.forEach((row) => {
            const tr = document.createElement("tr");
            tr.appendChild(makeRankCell(row.kwh_rank));
            tr.appendChild(makeRankCell(row.fee_rank));
            tr.appendChild(makeRankCell(row.order_rank));
            tr.appendChild(makeTextCell(row.station_name || "未知"));
            tr.appendChild(makeTextCell(row.district || "未知"));
            tr.appendChild(makeTextCell(formatCount(row.device_count)));
            tr.appendChild(makeTextCell(formatCount(row.order_cnt)));
            tr.appendChild(makeTextCell(formatDecimal(row.total_kwh)));
            tr.appendChild(makeTextCell(formatDecimal(row.total_fee)));
            tr.appendChild(makeTextCell(formatDecimal(row.avg_kwh)));
            fragment.appendChild(tr);
        });
        tbody.innerHTML = "";
        tbody.appendChild(fragment);
    }

    async function loadRanking(sort) {
        state.rankingSort = sort;
        const select = $("ranking-sort");
        const requestId = ++state.rankingRequest;
        if (select) {
            select.value = sort;
            select.disabled = true;
        }
        showTableMessage("正在加载排行数据...");
        try {
            const rows = await fetchJSON(`${API_BASE}/ranking?sort=${encodeURIComponent(sort)}`);
            if (requestId !== state.rankingRequest) return;
            renderRanking(rows);
        } catch (error) {
            if (requestId === state.rankingRequest) {
                showTableMessage("排行数据加载失败，请稍后重试", true);
            }
            console.error("全站排行加载失败：", error);
        } finally {
            if (requestId === state.rankingRequest && select) select.disabled = false;
        }
    }

    function bindEvents() {
        document.querySelectorAll("#top10-metric .metric-btn").forEach((button) => {
            button.addEventListener("click", () => loadTop10(button.dataset.metric));
        });
        const select = $("ranking-sort");
        if (select) {
            select.addEventListener("change", (event) => loadRanking(event.target.value));
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        initCharts();
        bindEvents();
        loadKpi();
        loadTop10(state.top10Metric);
        loadDistrict();
        loadRanking(state.rankingSort);
    });
})();
