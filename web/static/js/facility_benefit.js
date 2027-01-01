(() => {
    "use strict";

    const API_URL = "/api/facility-benefit/overview";

    const FACILITY_COLORS = {
        1: "#64748b",
        2: "#0f766e",
        3: "#1d4ed8",
        4: "#b45309",
    };
    const FALLBACK_COLORS = ["#1d4ed8", "#0f766e", "#b45309", "#64748b"];

    const BUBBLE_METRICS = {
        total_kwh: { label: "总充电量", shortLabel: "总电量", unit: "kWh", field: "total_kwh", kind: "decimal" },
        fee: { label: "总费用", shortLabel: "总费用", unit: "元", field: "total_fee", kind: "decimal" },
        order_cnt: { label: "订单数", shortLabel: "订单数", unit: "单", field: "order_cnt", kind: "count" },
    };

    const SORT_COLUMNS = {
        order_cnt: { label: "订单数", defaultDir: "desc" },
        total_kwh: { label: "总充电量", defaultDir: "desc" },
        total_fee: { label: "总费用", defaultDir: "desc" },
        avg_unit_price: { label: "平均单价", defaultDir: "desc" },
        avg_kwh: { label: "单均电量", defaultDir: "desc" },
        avg_fee: { label: "单均费用", defaultDir: "desc" },
        avg_hours: { label: "平均时长", defaultDir: "desc" },
        kwh_rank: { label: "电量排名", defaultDir: "asc" },
        fee_rank: { label: "费用排名", defaultDir: "asc" },
    };

    const state = {
        rows: [],
        totals: {},
        updatedAt: "",
        sortKey: "total_kwh",
        sortDir: "desc",
        bubbleMetric: "total_kwh",
        focusType: null,
    };

    let structureChart = null;
    let bubbleChart = null;
    let lastTrigger = null;
    let resizeFrame = 0;

    const intFmt = new Intl.NumberFormat("zh-CN");
    const decFmt = new Intl.NumberFormat("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });

    const $ = (id) => document.getElementById(id);

    function setText(id, text) {
        const element = $(id);
        if (element) element.textContent = text;
    }

    function escapeHtml(value) {
        return String(value ?? "").replace(/[&<>"']/g, (char) => {
            const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
            return map[char];
        });
    }

    function toNumber(value) {
        const number = Number(value);
        return Number.isFinite(number) ? number : 0;
    }

    function formatCount(value) {
        const number = Number(value);
        return Number.isFinite(number) ? intFmt.format(number) : "--";
    }

    function formatDecimal(value) {
        const number = Number(value);
        return Number.isFinite(number) ? decFmt.format(number) : "--";
    }

    function formatShare(value) {
        return `${formatDecimal(value)}%`;
    }

    function formatRank(value) {
        const number = Number(value);
        return Number.isFinite(number) && number > 0 ? String(Math.trunc(number)) : "--";
    }

    function formatUpdatedAt(value) {
        const text = String(value || "").trim().replace("T", " ");
        return text ? text.slice(0, 16) : "—";
    }

    function colorFor(row, index) {
        const type = Number(row.facility_type);
        if (FACILITY_COLORS[type]) return FACILITY_COLORS[type];
        const fallbackIndex = Number.isFinite(index) ? index : Math.max(0, type - 1);
        return FALLBACK_COLORS[fallbackIndex % FALLBACK_COLORS.length];
    }

    function byKwhDesc(rows) {
        return [...rows].sort((left, right) =>
            toNumber(right.total_kwh) - toNumber(left.total_kwh)
            || toNumber(left.facility_type) - toNumber(right.facility_type));
    }

    function comparisonInfo(value, baseline) {
        const diff = toNumber(value) - toNumber(baseline);
        if (Math.abs(diff) < 0.005) {
            return { className: "is-flat", relation: "与全站持平", delta: "", direction: 0 };
        }
        if (diff > 0) {
            return {
                className: "is-above",
                relation: "高于全站",
                delta: `+${formatDecimal(diff)}`,
                direction: 1,
            };
        }
        return {
            className: "is-below",
            relation: "低于全站",
            delta: formatDecimal(Math.abs(diff)),
            direction: -1,
        };
    }

    function comparisonMarkup(value, baseline, unit) {
        const comparison = comparisonInfo(value, baseline);
        const text = comparison.direction === 0
            ? comparison.relation
            : `${comparison.relation} ${comparison.delta} ${unit}`;
        return `<em class="comparison ${comparison.className}">${escapeHtml(text)}</em>`;
    }

    function showChartInitError(message) {
        ["structure-chart", "bubble-chart"].forEach((id) => {
            const element = $(id);
            if (!element) return;
            element.classList.add("is-error");
            element.innerHTML = `<div class="chart-error">${escapeHtml(message)}</div>`;
        });
    }

    function showChartError(message) {
        [structureChart, bubbleChart].forEach((chart) => {
            if (chart) {
                try {
                    chart.dispose();
                } catch (error) {
                    console.error("释放图表实例失败", error);
                }
            }
        });
        structureChart = null;
        bubbleChart = null;
        showChartInitError(message);
    }

    function initCharts() {
        if (!window.echarts) {
            showChartInitError("图表组件加载失败，请刷新页面重试。");
            return false;
        }
        const structureElement = $("structure-chart");
        const bubbleElement = $("bubble-chart");
        if (!structureElement || !bubbleElement) return false;

        try {
            structureChart = window.echarts.init(structureElement);
            bubbleChart = window.echarts.init(bubbleElement);
            const loading = {
                text: "正在加载...",
                color: "#1d4ed8",
                textColor: "#52657c",
                maskColor: "rgba(255, 255, 255, 0.72)",
            };
            structureChart.showLoading("default", loading);
            bubbleChart.showLoading("default", loading);
            return true;
        } catch (error) {
            console.error("初始化设施类型图表失败", error);
            if (structureChart) structureChart.dispose();
            if (bubbleChart) bubbleChart.dispose();
            structureChart = null;
            bubbleChart = null;
            showChartInitError("图表初始化失败，请刷新页面重试。");
            return false;
        }
    }

    function renderEmptyChart(chart, message) {
        chart.hideLoading();
        chart.clear();
        chart.setOption({
            graphic: [{
                type: "text",
                left: "center",
                top: "middle",
                style: {
                    text: message,
                    fill: "#64748b",
                    fontSize: 14,
                    fontFamily: "Microsoft YaHei, PingFang SC, sans-serif",
                },
            }],
        });
    }

    function renderKpis() {
        const totals = state.totals;
        const leader = byKwhDesc(state.rows)[0] || null;
        setText("kpi-avg-unit-price", formatDecimal(totals.avg_unit_price));
        setText("kpi-avg-kwh", formatDecimal(totals.avg_kwh));
        setText("kpi-avg-fee", formatDecimal(totals.avg_fee));
        setText("kpi-avg-hours", formatDecimal(totals.avg_hours));
        setText("kpi-leader-type", leader ? leader.facility_name : "--");
        setText("kpi-leader-share", leader ? formatDecimal(leader.kwh_share) : "--");
        setText(
            "facility-scope-range",
            state.rows.length
                ? `当前范围：全周期 · ${formatCount(totals.facility_type_cnt ?? state.rows.length)} 类设施`
                : "当前范围：暂无数据",
        );
        setText(
            "facility-scope-scale",
            state.rows.length
                ? `规模参考：${formatCount(totals.order_cnt)} 单 · ${formatDecimal(totals.total_kwh)} kWh · ${formatDecimal(totals.total_fee)} 元`
                : "规模参考：--",
        );

        const note = $("facility-heading-note");
        if (note) {
            note.textContent = state.rows.length
                ? `${formatCount(totals.facility_type_cnt ?? state.rows.length)} 类设施`
                : "暂无设施类型数据";
        }
    }

    function renderStructureAnnotation() {
        const container = $("structure-annotation");
        if (!container) return;
        if (!state.rows.length) {
            container.textContent = "暂无设施类型数据，无法生成结构贡献注释。";
            return;
        }

        const rows = state.rows;
        const leader = byKwhDesc(rows)[0];
        const gapRows = rows.map((row) => ({
            row,
            gap: toNumber(row.fee_share) - toNumber(row.kwh_share),
        }));
        const highestGap = gapRows.reduce((best, current) => (current.gap > best.gap ? current : best));
        const gapPhrase = highestGap.gap >= 0
            ? `费用占比 ${formatShare(highestGap.row.fee_share)}，高于电量占比 ${formatShare(highestGap.row.kwh_share)}`
            : `费用占比 ${formatShare(highestGap.row.fee_share)}，低于电量占比 ${formatShare(highestGap.row.kwh_share)}`;

        container.innerHTML = `<strong>读图：</strong>${escapeHtml(leader.facility_name)}电量占比最高（${formatShare(leader.kwh_share)}）；${escapeHtml(highestGap.row.facility_name)}${gapPhrase}。`;
    }

    function renderUnitSummary() {
        const container = $("unit-summary-list");
        if (!container) return;
        if (!state.rows.length) {
            container.innerHTML = '<p class="aside-placeholder">暂无设施类型数据。</p>';
            return;
        }

        const rows = [...state.rows].sort((left, right) =>
            toNumber(right.avg_fee) - toNumber(left.avg_fee)
            || toNumber(left.facility_type) - toNumber(right.facility_type));

        container.innerHTML = rows.map((row, index) => {
            const type = String(row.facility_type);
            const focused = state.focusType === type;
            const color = colorFor(row, index);
            const comparison = comparisonInfo(row.avg_fee, state.totals.avg_fee);
            const badgeText = comparison.direction === 0
                ? comparison.relation
                : `${comparison.relation} ${comparison.delta}`;
            return `
                <button type="button" class="unit-summary-item${focused ? " is-focused" : ""}" data-facility-type="${escapeHtml(type)}" aria-label="查看${escapeHtml(row.facility_name)}设施类型画像">
                    <span class="unit-summary-main">
                        <span class="facility-name"><span class="facility-dot" style="--facility-color:${color};" aria-hidden="true"></span>${escapeHtml(row.facility_name)}</span>
                        <span class="unit-summary-fee">${formatDecimal(row.avg_fee)}<small>元/单</small></span>
                        <span class="delta-badge ${comparison.className}">${escapeHtml(badgeText)}</span>
                    </span>
                    <span class="unit-summary-meta">单均电量 ${formatDecimal(row.avg_kwh)} kWh/单 · 平均单价 ${formatDecimal(row.avg_unit_price)} 元/kWh · 平均时长 ${formatDecimal(row.avg_hours)} 小时</span>
                </button>
            `;
        }).join("");
    }

    function sortRows(rows, key, direction) {
        const factor = direction === "asc" ? 1 : -1;
        return [...rows].sort((left, right) => {
            const difference = (toNumber(left[key]) - toNumber(right[key])) * factor;
            if (difference !== 0) return difference;
            return toNumber(left.facility_type) - toNumber(right.facility_type);
        });
    }

    function updateSortHeaders(rowCount) {
        document.querySelectorAll(".facility-table [data-sort-key]").forEach((button) => {
            const key = button.dataset.sortKey;
            const active = key === state.sortKey;
            const label = (SORT_COLUMNS[key] && SORT_COLUMNS[key].label) || key;
            button.classList.toggle("is-active", active);
            const headerCell = button.closest("th");
            if (headerCell) {
                headerCell.setAttribute(
                    "aria-sort",
                    active ? (state.sortDir === "asc" ? "ascending" : "descending") : "none",
                );
            }
            const icon = button.querySelector(".sort-icon");
            if (icon) {
                icon.textContent = active ? (state.sortDir === "asc" ? "↑" : "↓") : "↕";
            }
            button.setAttribute(
                "aria-label",
                active
                    ? `按${label}排序，当前${state.sortDir === "asc" ? "升序" : "降序"}，点击切换方向`
                    : `按${label}排序`,
            );
        });

        if (rowCount > 0) {
            const label = (SORT_COLUMNS[state.sortKey] && SORT_COLUMNS[state.sortKey].label) || "";
            setText(
                "facility-result-count",
                `共 ${rowCount} 类设施 · 按${label}${state.sortDir === "asc" ? "升序" : "降序"}`,
            );
        }
    }

    function renderTable() {
        const body = $("facility-table-body");
        if (!body) return;

        if (!state.rows.length) {
            body.innerHTML = '<tr><td colspan="14" class="table-status">暂无设施类型数据</td></tr>';
            updateSortHeaders(0);
            setText("facility-result-count", "共 0 类设施");
            return;
        }

        const rows = sortRows(state.rows, state.sortKey, state.sortDir);
        body.innerHTML = rows.map((row) => {
            const type = String(row.facility_type);
            const color = colorFor(row);
            const focused = state.focusType === type;
            const name = escapeHtml(row.facility_name);
            return `
                <tr data-facility-type="${escapeHtml(type)}"${focused ? ' class="is-focused"' : ""}>
                    <td><span class="facility-name"><span class="facility-dot" style="--facility-color:${color};" aria-hidden="true"></span>${name}</span></td>
                    <td><span class="cell-main">${formatCount(row.order_cnt)}</span></td>
                    <td>${formatShare(row.order_share)}</td>
                    <td><span class="cell-main">${formatDecimal(row.total_kwh)}</span></td>
                    <td>${formatShare(row.kwh_share)}</td>
                    <td><span class="cell-main">${formatDecimal(row.total_fee)}</span></td>
                    <td>${formatShare(row.fee_share)}</td>
                    <td>${formatDecimal(row.avg_unit_price)}</td>
                    <td>${formatDecimal(row.avg_kwh)}</td>
                    <td>${formatDecimal(row.avg_fee)}</td>
                    <td>${formatDecimal(row.avg_hours)}</td>
                    <td><span class="rank-chip">${formatRank(row.kwh_rank)}</span></td>
                    <td><span class="rank-chip">${formatRank(row.fee_rank)}</span></td>
                    <td><button type="button" class="facility-row-btn" data-facility-type="${escapeHtml(type)}" aria-label="查看${name}设施类型画像">查看画像</button></td>
                </tr>
            `;
        }).join("");
        updateSortHeaders(rows.length);
    }

    function structureTooltip(params) {
        const data = params.data || {};
        const rawText = data.unit === "单" ? formatCount(data.raw) : formatDecimal(data.raw);
        return `
            <div style="font-weight:600;margin-bottom:4px;color:#10233f;">${escapeHtml(params.seriesName)}</div>
            <div>${escapeHtml(data.metricLabel)}：${rawText} ${escapeHtml(data.unit)}</div>
            <div>占该口径合计：${formatDecimal(data.value)}%</div>
        `;
    }

    function renderStructureChart() {
        if (!structureChart) return;
        const rows = state.rows;
        if (!rows.length) {
            renderEmptyChart(structureChart, "暂无设施类型结构数据");
            return;
        }

        const categories = ["订单结构", "电量结构", "费用结构"];
        const shareFields = [
            { field: "order_share", rawField: "order_cnt", unit: "单", metricLabel: "订单数" },
            { field: "kwh_share", rawField: "total_kwh", unit: "kWh", metricLabel: "总充电量" },
            { field: "fee_share", rawField: "total_fee", unit: "元", metricLabel: "总费用" },
        ];
        const focus = state.focusType;

        const series = rows.map((row, index) => {
            const color = colorFor(row, index);
            const type = String(row.facility_type);
            const inFocus = focus === null || focus === type;
            const selected = focus === type;
            return {
                name: row.facility_name,
                type: "bar",
                stack: "share",
                barWidth: 34,
                emphasis: { focus: "series" },
                itemStyle: {
                    color,
                    opacity: inFocus ? 1 : 0.2,
                    borderColor: selected ? "#0f172a" : "transparent",
                    borderWidth: selected ? 1.5 : 0,
                },
                label: {
                    show: inFocus,
                    position: "inside",
                    color: "#ffffff",
                    fontSize: 12,
                    fontWeight: 600,
                    formatter: (params) => (toNumber(params.value) >= 8 ? `${toNumber(params.value).toFixed(1)}%` : ""),
                },
                data: shareFields.map((field) => ({
                    value: toNumber(row[field.field]),
                    raw: toNumber(row[field.rawField]),
                    unit: field.unit,
                    metricLabel: field.metricLabel,
                })),
            };
        });

        structureChart.hideLoading();
        structureChart.setOption({
            animationDuration: 350,
            tooltip: {
                trigger: "item",
                confine: true,
                formatter: structureTooltip,
            },
            legend: {
                top: 0,
                left: 0,
                icon: "circle",
                itemWidth: 9,
                itemHeight: 9,
                itemGap: 18,
                textStyle: { color: "#475569", fontSize: 12 },
                data: rows.map((row) => row.facility_name),
            },
            grid: { left: 82, right: 28, top: 48, bottom: 34, containLabel: false },
            xAxis: {
                type: "value",
                min: 0,
                max: 100,
                interval: 20,
                axisLabel: { color: "#64748b", formatter: "{value}%" },
                axisLine: { show: false },
                axisTick: { show: false },
                splitLine: { lineStyle: { color: "#e9eff5" } },
            },
            yAxis: {
                type: "category",
                inverse: true,
                data: categories,
                axisLine: { lineStyle: { color: "#cbd5e1" } },
                axisTick: { show: false },
                axisLabel: { color: "#334155", fontSize: 12 },
                splitLine: { show: false },
            },
            series,
        }, { notMerge: true });
    }

    function bubbleTooltip(params) {
        const row = state.rows[params.seriesIndex];
        if (!row) return "";
        const metric = BUBBLE_METRICS[state.bubbleMetric] || BUBBLE_METRICS.total_kwh;
        const raw = toNumber(row[metric.field]);
        const rawText = metric.kind === "count" ? formatCount(raw) : formatDecimal(raw);
        return `
            <div style="font-weight:600;margin-bottom:4px;color:#10233f;">${escapeHtml(row.facility_name)}</div>
            <div>单均电量：${formatDecimal(row.avg_kwh)} kWh/单</div>
            <div>单均费用：${formatDecimal(row.avg_fee)} 元/单</div>
            <div>${escapeHtml(metric.label)}：${rawText} ${escapeHtml(metric.unit)}</div>
        `;
    }

    function renderBubbleChart() {
        if (!bubbleChart) return;
        const rows = state.rows;
        if (!rows.length) {
            renderEmptyChart(bubbleChart, "暂无设施类型单均数据");
            return;
        }

        const metric = BUBBLE_METRICS[state.bubbleMetric] || BUBBLE_METRICS.total_kwh;
        const focus = state.focusType;
        const maxMetric = Math.max(...rows.map((row) => toNumber(row[metric.field])), 0);
        const bubbleSize = (value) => {
            if (maxMetric <= 0) return 18;
            return 18 + 34 * Math.sqrt(Math.max(0, toNumber(value)) / maxMetric);
        };

        const xValues = rows.map((row) => toNumber(row.avg_kwh));
        const yValues = rows.map((row) => toNumber(row.avg_fee));
        const xMin = Math.floor((Math.min(...xValues) - 0.3) * 2) / 2;
        const xMax = Math.ceil((Math.max(...xValues) + 0.3) * 2) / 2;
        const yMin = Math.floor((Math.min(...yValues) - 0.5) * 2) / 2;
        const yMax = Math.ceil((Math.max(...yValues) + 0.5) * 2) / 2;

        const series = rows.map((row, index) => {
            const color = colorFor(row, index);
            const type = String(row.facility_type);
            const inFocus = focus === null || focus === type;
            const selected = focus === type;
            const item = {
                name: row.facility_name,
                type: "scatter",
                symbolSize: (value) => bubbleSize(value[2]),
                data: [{
                    name: row.facility_name,
                    value: [
                        toNumber(row.avg_kwh),
                        toNumber(row.avg_fee),
                        toNumber(row[metric.field]),
                    ],
                }],
                itemStyle: {
                    color,
                    opacity: inFocus ? 0.9 : 0.2,
                    borderColor: selected ? "#0f172a" : "#ffffff",
                    borderWidth: selected ? 3 : 2,
                },
                label: {
                    show: inFocus,
                    position: "top",
                    distance: 6,
                    color: "#334155",
                    fontSize: 12,
                    fontWeight: 600,
                    formatter: () => row.facility_name,
                },
                emphasis: {
                    scale: true,
                    itemStyle: { borderColor: "#0f172a", borderWidth: 2 },
                },
                z: selected ? 5 : 2,
            };

            if (index === 0) {
                item.markLine = {
                    silent: true,
                    symbol: ["none", "none"],
                    lineStyle: { color: "#94a3b8", type: "dashed", width: 1.2 },
                    label: { show: false },
                    data: [
                        { xAxis: toNumber(state.totals.avg_kwh) },
                        { yAxis: toNumber(state.totals.avg_fee) },
                    ],
                };
            }
            return item;
        });

        bubbleChart.hideLoading();
        bubbleChart.setOption({
            animationDuration: 350,
            tooltip: {
                trigger: "item",
                confine: true,
                formatter: bubbleTooltip,
            },
            legend: {
                top: 0,
                left: 0,
                icon: "circle",
                itemWidth: 9,
                itemHeight: 9,
                itemGap: 18,
                textStyle: { color: "#475569", fontSize: 12 },
                data: rows.map((row) => row.facility_name),
            },
            grid: { left: 78, right: 34, top: 58, bottom: 58, containLabel: false },
            xAxis: {
                type: "value",
                min: xMin,
                max: xMax,
                name: "单均电量（kWh/单）",
                nameLocation: "middle",
                nameGap: 34,
                nameTextStyle: { color: "#475569", fontSize: 12 },
                axisLabel: { color: "#64748b", formatter: (value) => Number(value).toFixed(1) },
                axisLine: { lineStyle: { color: "#cbd5e1" } },
                axisTick: { show: false },
                splitLine: { lineStyle: { color: "#e9eff5" } },
            },
            yAxis: {
                type: "value",
                min: yMin,
                max: yMax,
                name: "单均费用（元/单）",
                nameLocation: "end",
                nameGap: 12,
                nameTextStyle: { color: "#475569", fontSize: 12, align: "left" },
                axisLabel: { color: "#64748b", formatter: (value) => Number(value).toFixed(1) },
                axisLine: { lineStyle: { color: "#cbd5e1" } },
                axisTick: { show: false },
                splitLine: { lineStyle: { color: "#e9eff5" } },
            },
            series,
        }, { notMerge: true });
    }

    function updateBubbleSubtitle() {
        const metric = BUBBLE_METRICS[state.bubbleMetric] || BUBBLE_METRICS.total_kwh;
        setText(
            "bubble-subtitle",
            `气泡位置表示单均电量与单均费用，气泡大小表示${metric.label}，虚线为全站均值。`,
        );
    }

    function renderCharts() {
        if (!structureChart || !bubbleChart) return;
        renderStructureChart();
        renderBubbleChart();
        updateBubbleSubtitle();
    }

    function syncFocusClasses() {
        document.querySelectorAll("#facility-table-body tr[data-facility-type]").forEach((row) => {
            row.classList.toggle("is-focused", state.focusType === row.dataset.facilityType);
        });
        document.querySelectorAll("#unit-summary-list .unit-summary-item[data-facility-type]").forEach((button) => {
            button.classList.toggle("is-focused", state.focusType === button.dataset.facilityType);
        });
    }

    function renderFocusState() {
        syncFocusClasses();
        if (structureChart) renderStructureChart();
        if (bubbleChart) renderBubbleChart();
    }

    function renderAll() {
        renderKpis();
        renderStructureAnnotation();
        renderUnitSummary();
        renderTable();
        renderCharts();
        syncFocusClasses();
    }

    function renderDrawer(row) {
        const title = $("facility-drawer-title");
        const subtitle = $("facility-drawer-subtitle");
        const body = $("facility-drawer-body");
        if (!title || !subtitle || !body) return;

        const kwhRank = formatRank(row.kwh_rank);
        const feeRank = formatRank(row.fee_rank);
        title.textContent = row.facility_name;
        subtitle.textContent = `订单占比 ${formatShare(row.order_share)} · 电量排名第 ${kwhRank} 位 · 费用排名第 ${feeRank} 位`;

        body.innerHTML = `
            <section class="facility-drawer-section">
                <h3>规模贡献</h3>
                <div class="facility-detail-metrics facility-detail-metrics--three">
                    <div class="facility-detail-metric">
                        <span>订单数</span>
                        <strong>${formatCount(row.order_cnt)}<small>单</small></strong>
                        <em>占全站 ${formatShare(row.order_share)}</em>
                    </div>
                    <div class="facility-detail-metric">
                        <span>总充电量</span>
                        <strong>${formatDecimal(row.total_kwh)}<small>kWh</small></strong>
                        <em>占全站 ${formatShare(row.kwh_share)}</em>
                    </div>
                    <div class="facility-detail-metric">
                        <span>总充电费用</span>
                        <strong>${formatDecimal(row.total_fee)}<small>元</small></strong>
                        <em>占全站 ${formatShare(row.fee_share)}</em>
                    </div>
                </div>
            </section>
            <section class="facility-drawer-section">
                <h3>单均表现</h3>
                <div class="facility-detail-metrics">
                    <div class="facility-detail-metric">
                        <span>平均单价</span>
                        <strong>${formatDecimal(row.avg_unit_price)}<small>元/kWh</small></strong>
                        ${comparisonMarkup(row.avg_unit_price, state.totals.avg_unit_price, "元/kWh")}
                    </div>
                    <div class="facility-detail-metric">
                        <span>单均电量</span>
                        <strong>${formatDecimal(row.avg_kwh)}<small>kWh/单</small></strong>
                        ${comparisonMarkup(row.avg_kwh, state.totals.avg_kwh, "kWh/单")}
                    </div>
                    <div class="facility-detail-metric">
                        <span>单均费用</span>
                        <strong>${formatDecimal(row.avg_fee)}<small>元/单</small></strong>
                        ${comparisonMarkup(row.avg_fee, state.totals.avg_fee, "元/单")}
                    </div>
                    <div class="facility-detail-metric">
                        <span>平均充电时长</span>
                        <strong>${formatDecimal(row.avg_hours)}<small>小时/单</small></strong>
                        ${comparisonMarkup(row.avg_hours, state.totals.avg_hours, "小时/单")}
                    </div>
                </div>
            </section>
            <div class="facility-rank-tags" aria-label="设施类型排名">
                <span class="facility-rank-tag">电量排名 第 ${kwhRank} 位</span>
                <span class="facility-rank-tag">费用排名 第 ${feeRank} 位</span>
            </div>
            <p class="panel-footnote">排名为四类设施中的位次；单均指标 = 总量 ÷ 订单数；全站平均充电时长按订单数加权。数据更新时间：${escapeHtml(formatUpdatedAt(state.updatedAt))}。</p>
        `;
    }

    function resolveFocusTrigger(trigger) {
        if (trigger instanceof HTMLElement) {
            if (typeof trigger.focus === "function" && trigger.tabIndex >= 0) return trigger;
            const innerButton = trigger.querySelector("button, [href], [tabindex]");
            if (innerButton instanceof HTMLElement) return innerButton;
        }
        return document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }

    function openFacilityDrawer(facilityType, trigger) {
        const row = state.rows.find((item) => String(item.facility_type) === String(facilityType));
        const drawer = $("facility-drawer");
        const backdrop = $("facility-drawer-backdrop");
        const page = document.querySelector(".facility-page");
        if (!row || !drawer || !backdrop) return;

        lastTrigger = resolveFocusTrigger(trigger);
        state.focusType = String(row.facility_type);
        renderFocusState();
        renderDrawer(row);

        drawer.hidden = false;
        backdrop.hidden = false;
        document.body.classList.add("drawer-open");
        if (page) page.setAttribute("inert", "");
        const closeButton = $("facility-drawer-close");
        if (closeButton) closeButton.focus();
        else drawer.focus();
    }

    function closeFacilityDrawer() {
        const drawer = $("facility-drawer");
        const backdrop = $("facility-drawer-backdrop");
        const page = document.querySelector(".facility-page");
        if (!drawer || drawer.hidden) return;

        drawer.hidden = true;
        if (backdrop) backdrop.hidden = true;
        document.body.classList.remove("drawer-open");
        if (page) page.removeAttribute("inert");

        state.focusType = null;
        renderFocusState();

        const target = lastTrigger;
        lastTrigger = null;
        if (target && document.contains(target) && typeof target.focus === "function") {
            window.requestAnimationFrame(() => target.focus());
        }
    }

    function handleDrawerKeydown(event) {
        const drawer = $("facility-drawer");
        if (!drawer || drawer.hidden) return;

        if (event.key === "Escape") {
            event.preventDefault();
            closeFacilityDrawer();
            return;
        }
        if (event.key !== "Tab") return;

        const focusables = Array.from(drawer.querySelectorAll(
            'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        )).filter((element) => !element.disabled && element.getClientRects().length > 0);
        if (!focusables.length) {
            event.preventDefault();
            drawer.focus();
            return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
            if (active === first || !drawer.contains(active)) {
                event.preventDefault();
                last.focus();
            }
        } else if (active === last || !drawer.contains(active)) {
            event.preventDefault();
            first.focus();
        }
    }

    function bindEvents() {
        const sortButtons = document.querySelectorAll(".facility-table [data-sort-key]");
        sortButtons.forEach((button) => {
            button.addEventListener("click", () => {
                const key = button.dataset.sortKey;
                if (!SORT_COLUMNS[key]) return;
                if (state.sortKey === key) {
                    state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
                } else {
                    state.sortKey = key;
                    state.sortDir = SORT_COLUMNS[key].defaultDir;
                }
                renderTable();
                syncFocusClasses();
            });
        });

        const tableBody = $("facility-table-body");
        if (tableBody) {
            tableBody.addEventListener("click", (event) => {
                const target = event.target instanceof Element ? event.target : null;
                const trigger = target ? target.closest("[data-facility-type]") : null;
                if (!trigger || !tableBody.contains(trigger)) return;
                openFacilityDrawer(trigger.dataset.facilityType, trigger);
            });
        }

        const unitSummary = $("unit-summary-list");
        if (unitSummary) {
            unitSummary.addEventListener("click", (event) => {
                const target = event.target instanceof Element ? event.target : null;
                const trigger = target ? target.closest("[data-facility-type]") : null;
                if (!trigger || !unitSummary.contains(trigger)) return;
                openFacilityDrawer(trigger.dataset.facilityType, trigger);
            });
        }

        document.querySelectorAll("[data-bubble-metric]").forEach((button) => {
            button.addEventListener("click", () => {
                const metric = button.dataset.bubbleMetric;
                if (!BUBBLE_METRICS[metric]) return;
                state.bubbleMetric = metric;
                document.querySelectorAll("[data-bubble-metric]").forEach((item) => {
                    const active = item.dataset.bubbleMetric === metric;
                    item.classList.toggle("active", active);
                    item.setAttribute("aria-pressed", active ? "true" : "false");
                });
                updateBubbleSubtitle();
                if (bubbleChart) renderBubbleChart();
            });
        });

        const closeButton = $("facility-drawer-close");
        if (closeButton) closeButton.addEventListener("click", closeFacilityDrawer);
        const backdrop = $("facility-drawer-backdrop");
        if (backdrop) backdrop.addEventListener("click", closeFacilityDrawer);

        document.addEventListener("keydown", handleDrawerKeydown);
        window.addEventListener("resize", () => {
            if (resizeFrame) window.cancelAnimationFrame(resizeFrame);
            resizeFrame = window.requestAnimationFrame(() => {
                resizeFrame = 0;
                if (structureChart) structureChart.resize();
                if (bubbleChart) bubbleChart.resize();
            });
        });
    }

    function showLoadError(message) {
        let banner = $("facility-load-error");
        if (!banner) {
            const page = document.querySelector(".facility-page");
            if (page) {
                banner = document.createElement("div");
                banner.id = "facility-load-error";
                banner.className = "facility-load-error";
                banner.setAttribute("role", "alert");
                page.insertBefore(banner, page.children[1] || null);
            }
        }
        if (banner) banner.textContent = message;

        setText("facility-heading-note", "加载失败");
        setText("facility-scope-range", "当前范围：加载失败");
        setText("facility-scope-scale", "规模参考：--");
        ["kpi-avg-unit-price", "kpi-avg-kwh", "kpi-avg-fee", "kpi-avg-hours", "kpi-leader-type", "kpi-leader-share"]
            .forEach((id) => setText(id, "--"));
        const annotation = $("structure-annotation");
        if (annotation) annotation.textContent = "数据加载失败，暂无法生成结构贡献注释。";
        const unitList = $("unit-summary-list");
        if (unitList) unitList.innerHTML = '<p class="aside-placeholder">数据加载失败，暂无法生成单均对比。</p>';
        const tableBody = $("facility-table-body");
        if (tableBody) {
            tableBody.innerHTML = '<tr><td colspan="14" class="table-status">数据加载失败，请稍后重试</td></tr>';
        }
        setText("facility-result-count", "加载失败");
    }

    async function loadOverview() {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 12000);
        try {
            const response = await fetch(API_URL, {
                headers: { Accept: "application/json" },
                signal: controller.signal,
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const payload = await response.json();
            state.rows = Array.isArray(payload.rows) ? payload.rows : [];
            state.totals = payload.totals && typeof payload.totals === "object" ? payload.totals : {};
            state.updatedAt = payload.updated_at || "";
            renderAll();
        } catch (error) {
            if (error && error.name === "AbortError") console.error("加载设施类型效益数据超时");
            else console.error("加载设施类型效益数据失败", error);
            state.rows = [];
            showLoadError("设施类型效益数据加载失败，请稍后重试。");
            if (structureChart || bubbleChart) showChartError("设施类型效益数据加载失败，请稍后重试。");
        } finally {
            window.clearTimeout(timeout);
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        const chartsReady = initCharts();
        bindEvents();
        if (chartsReady) {
            structureChart.on("click", (params) => {
                if (params.componentType !== "series") return;
                const row = state.rows[params.seriesIndex];
                if (row) openFacilityDrawer(row.facility_type, $("structure-chart"));
            });
            bubbleChart.on("click", (params) => {
                if (params.componentType !== "series") return;
                const row = state.rows[params.seriesIndex];
                if (row) openFacilityDrawer(row.facility_type, $("bubble-chart"));
            });
        }
        loadOverview();
    });
})();
