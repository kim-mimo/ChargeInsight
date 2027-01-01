(() => {
    "use strict";

    const API_URL = "/api/time-pattern/overview";
    const WEEK_TYPES = ["工作日", "周末"];
    const WEEKDAY_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
    const PERIOD_ORDER = ["凌晨低谷", "早高峰", "日间平峰", "晚高峰", "夜间"];
    const METRICS = {
        order: {
            label: "订单数",
            field: "order_cnt",
            unit: "单",
            color: "#1d4ed8",
            ramp: ["#eff6ff", "#bfdbfe", "#60a5fa", "#1d4ed8", "#1e3a8a"],
        },
        kwh: {
            label: "总充电量",
            field: "total_kwh",
            unit: "kWh",
            color: "#0f766e",
            ramp: ["#ecfdf5", "#a7f3d0", "#34d399", "#0f766e", "#115e59"],
        },
        fee: {
            label: "总费用",
            field: "total_fee",
            unit: "元",
            color: "#6d28d9",
            ramp: ["#f5f3ff", "#ddd6fe", "#8b5cf6", "#6d28d9", "#4c1d95"],
        },
    };
    const TREND_SUBTITLES = {
        month: "按月汇总；点击某个月数据点下钻至该月按日走势。",
        weekday: "按星期几汇总；点击数据点筛选下方该星期明细。",
        day: "按日汇总；点击某日数据点将日期范围收窄到该日。",
    };

    const intFmt = new Intl.NumberFormat("zh-CN");
    const decFmt = new Intl.NumberFormat("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
    const pct1Fmt = new Intl.NumberFormat("zh-CN", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
    });
    const pct2Fmt = new Intl.NumberFormat("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
    const axisNumberFmt = new Intl.NumberFormat("zh-CN", {
        maximumFractionDigits: 0,
    });
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const state = {
        rows: [],
        loaded: false,
        minDate: "",
        maxDate: "",
        startDate: "",
        endDate: "",
        weekType: "",
        metric: "order",
        heatmapMode: "absolute",
        trendGranularity: "month",
        detailFilter: null,
        page: 1,
        pageSize: 20,
        tableSort: "datetime_desc",
        drawerKey: null,
    };

    let heatmapChart = null;
    let trendChart = null;
    let periodChart = null;
    let currentHeatmap = null;
    let currentTrend = [];
    let currentPeriods = [];
    let lastDrawerTrigger = null;
    let resizeFrame = 0;

    const $ = (id) => document.getElementById(id);

    function toNumber(value) {
        const number = Number(value);
        return Number.isFinite(number) ? number : 0;
    }

    function setText(id, text) {
        const element = $(id);
        if (element) element.textContent = text;
    }

    function escapeHtml(value) {
        return String(value == null ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function formatCount(value) {
        const number = Number(value);
        return Number.isFinite(number) ? intFmt.format(number) : "--";
    }

    function formatDecimal(value) {
        const number = Number(value);
        return Number.isFinite(number) ? decFmt.format(number) : "--";
    }

    function formatPercent(ratio, digits = 2) {
        const number = Number(ratio);
        if (!Number.isFinite(number)) return "--";
        return `${(digits === 1 ? pct1Fmt : pct2Fmt).format(number * 100)}%`;
    }

    function formatMetricValue(value, metricKey) {
        return metricKey === "order" ? formatCount(value) : formatDecimal(value);
    }

    function formatAxisNumber(value) {
        const number = Number(value);
        return Number.isFinite(number) ? axisNumberFmt.format(number) : "";
    }

    function formatHourRange(hour) {
        const start = ((Math.trunc(Number(hour)) % 24) + 24) % 24;
        const end = (start + 1) % 24;
        return `${String(start).padStart(2, "0")}:00–${String(end).padStart(2, "0")}:00`;
    }

    function parseDate(dateString) {
        return new Date(`${dateString}T00:00:00Z`);
    }

    function formatDate(date) {
        return date.toISOString().slice(0, 10);
    }

    function getWeekdayIndex(dateString) {
        return (parseDate(dateString).getUTCDay() + 6) % 7;
    }

    function weekdayName(dateString) {
        return WEEKDAY_NAMES[getWeekdayIndex(dateString)];
    }

    function daysInMonth(year, month) {
        return new Date(Date.UTC(year, month, 0)).getUTCDate();
    }

    function lastDayOfMonth(monthKey) {
        const [year, month] = monthKey.split("-").map(Number);
        return `${monthKey}-${String(daysInMonth(year, month)).padStart(2, "0")}`;
    }

    function monthsBetween(startDate, endDate) {
        const [startYear, startMonth] = startDate.slice(0, 7).split("-").map(Number);
        const endKey = endDate.slice(0, 7);
        const months = [];
        let year = startYear;
        let month = startMonth;
        for (let guard = 0; guard < 2400; guard += 1) {
            const key = `${year}-${String(month).padStart(2, "0")}`;
            if (key > endKey) break;
            months.push(key);
            month += 1;
            if (month > 12) {
                month = 1;
                year += 1;
            }
        }
        return months;
    }

    function enumerateDates(startDate, endDate) {
        const dates = [];
        let cursor = parseDate(startDate);
        const end = parseDate(endDate);
        for (let guard = 0; guard < 4000 && cursor <= end; guard += 1) {
            dates.push(formatDate(cursor));
            cursor = new Date(cursor.getTime() + 86400000);
        }
        return dates;
    }

    function normalizeDateString(value) {
        return /^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) ? String(value) : "";
    }

    function clampDate(value, min, max) {
        if (value < min) return min;
        if (value > max) return max;
        return value;
    }

    function getDateScopedRows() {
        return state.rows.filter(
            (row) => row.stat_date >= state.startDate && row.stat_date <= state.endDate,
        );
    }

    function getScopedRows() {
        const rows = getDateScopedRows();
        return state.weekType ? rows.filter((row) => row.week_flag === state.weekType) : rows;
    }

    function sumField(rows, field) {
        return rows.reduce((total, row) => total + toNumber(row[field]), 0);
    }

    function getRecordKey(row) {
        return `${row.week_flag}|${row.stat_date}|${Number(row.start_hour)}`;
    }

    function getRecordByKey(key) {
        return state.rows.find((row) => getRecordKey(row) === key) || null;
    }

    function describeFilter(filter) {
        if (!filter) return "";
        if (filter.type === "cell") return `${filter.weekFlag} · ${formatHourRange(filter.hour)}`;
        if (filter.type === "period") return `${filter.timePeriod}时段`;
        if (filter.type === "weekday") return WEEKDAY_NAMES[filter.day] || "--";
        return "";
    }

    function describeRange() {
        if (state.startDate === state.minDate && state.endDate === state.maxDate) return "全周期";
        if (state.startDate === state.endDate) return state.startDate;
        return `${state.startDate} 至 ${state.endDate}`;
    }

    function computeKpis(rows, dateRows) {
        const hourOrders = Array.from({ length: 24 }, () => 0);
        const activeDateSet = new Set();
        let totalOrders = 0;
        rows.forEach((row) => {
            const hour = Number(row.start_hour);
            const orders = toNumber(row.order_cnt);
            totalOrders += orders;
            if (hour >= 0 && hour < 24) hourOrders[hour] += orders;
            if (row.stat_date) activeDateSet.add(row.stat_date);
        });

        const rankedHours = hourOrders
            .map((value, hour) => ({ hour, value }))
            .sort((left, right) => right.value - left.value || left.hour - right.hour);
        const peak = rankedHours[0] || { hour: null, value: 0 };
        const top4Value = rankedHours.slice(0, 4).reduce((total, item) => total + item.value, 0);
        const dateOrders = sumField(dateRows, "order_cnt");
        const weekendOrders = dateRows
            .filter((row) => row.week_flag === "周末")
            .reduce((total, row) => total + toNumber(row.order_cnt), 0);
        const activeDays = activeDateSet.size;
        const hasOrders = totalOrders > 0;

        return {
            activeDays,
            totalOrders,
            totalKwh: sumField(rows, "total_kwh"),
            totalFee: sumField(rows, "total_fee"),
            peakHour: hasOrders ? peak.hour : null,
            peakOrders: hasOrders ? peak.value : 0,
            peakShare: hasOrders ? peak.value / totalOrders : null,
            top4Value,
            top4Share: hasOrders ? top4Value / totalOrders : null,
            activeAvg: activeDays > 0 ? totalOrders / activeDays : null,
            dateOrders,
            weekendOrders,
            weekendShare: dateOrders > 0 ? weekendOrders / dateOrders : null,
        };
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

    function announce(message) {
        setText("time-live-status", message);
    }

    function scrollToRecords() {
        const section = $("records-section");
        if (!section) return;
        section.scrollIntoView({
            behavior: reducedMotion.matches ? "auto" : "smooth",
            block: "start",
        });
    }

    function syncControls() {
        const startInput = $("time-start-date");
        const endInput = $("time-end-date");
        if (startInput) {
            startInput.disabled = !state.loaded;
            if (state.minDate) {
                startInput.min = state.minDate;
                startInput.max = state.maxDate;
            }
            startInput.value = state.startDate || "";
        }
        if (endInput) {
            endInput.disabled = !state.loaded;
            if (state.minDate) {
                endInput.min = state.minDate;
                endInput.max = state.maxDate;
            }
            endInput.value = state.endDate || "";
        }

        document.querySelectorAll("#time-week-filter [data-week]").forEach((button) => {
            const active = button.dataset.week === state.weekType;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", active ? "true" : "false");
        });
        document.querySelectorAll("#time-metric [data-time-metric]").forEach((button) => {
            const active = button.dataset.timeMetric === state.metric;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", active ? "true" : "false");
        });
        document.querySelectorAll("#heatmap-mode [data-heatmap-mode]").forEach((button) => {
            const active = button.dataset.heatmapMode === state.heatmapMode;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", active ? "true" : "false");
        });
        document.querySelectorAll("#trend-granularity [data-granularity]").forEach((button) => {
            const active = button.dataset.granularity === state.trendGranularity;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", active ? "true" : "false");
        });

        const sortSelect = $("time-sort");
        if (sortSelect) sortSelect.value = state.tableSort;
        const pageSizeSelect = $("time-page-size");
        if (pageSizeSelect) pageSizeSelect.value = String(state.pageSize);

        const resetButton = $("time-reset");
        if (resetButton) resetButton.disabled = !state.loaded || isDefaultState();
    }

    function isDefaultState() {
        return state.startDate === state.minDate
            && state.endDate === state.maxDate
            && state.weekType === ""
            && state.metric === "order"
            && state.heatmapMode === "absolute"
            && state.trendGranularity === "month"
            && state.detailFilter === null
            && state.tableSort === "datetime_desc"
            && state.pageSize === 20;
    }

    function renderScope(rows) {
        const activeDays = new Set(state.rows.map((row) => row.stat_date)).size;
        setText(
            "time-heading-note",
            state.rows.length
                ? `${formatCount(activeDays)} 个活跃日 · ${formatCount(state.rows.length)} 条小时记录`
                : "暂无时间规律数据",
        );
        const weekLabel = state.weekType || "全部日期类型";
        setText("time-scope-range", `当前范围：${describeRange()} · ${weekLabel}`);
        setText(
            "time-scope-scale",
            `规模参考：${formatCount(sumField(rows, "order_cnt"))} 单 · ${formatDecimal(sumField(rows, "total_kwh"))} kWh · ${formatDecimal(sumField(rows, "total_fee"))} 元`,
        );
    }

    function renderKpis(kpis) {
        setText("kpi-peak-slot", kpis.peakHour === null ? "--" : formatHourRange(kpis.peakHour));
        setText("kpi-peak-share", kpis.peakShare === null ? "--" : pct2Fmt.format(kpis.peakShare * 100));
        setText("kpi-top4-share", kpis.top4Share === null ? "--" : pct2Fmt.format(kpis.top4Share * 100));
        setText("kpi-active-avg", kpis.activeAvg === null ? "--" : formatDecimal(kpis.activeAvg));
        setText("kpi-active-days", formatCount(kpis.activeDays));
        setText(
            "kpi-weekend-share",
            kpis.weekendShare === null ? "--" : pct2Fmt.format(kpis.weekendShare * 100),
        );
    }

    function buildHeatmapSummary(rows) {
        const raw = {};
        WEEK_TYPES.forEach((week) => {
            raw[week] = Array.from({ length: 24 }, () => ({
                order_cnt: 0,
                total_kwh: 0,
                total_fee: 0,
            }));
        });
        rows.forEach((row) => {
            if (!raw[row.week_flag]) return;
            const hour = Number(row.start_hour);
            if (!Number.isInteger(hour) || hour < 0 || hour > 23) return;
            const cell = raw[row.week_flag][hour];
            cell.order_cnt += toNumber(row.order_cnt);
            cell.total_kwh += toNumber(row.total_kwh);
            cell.total_fee += toNumber(row.total_fee);
        });

        const meta = METRICS[state.metric];
        const rowTotals = {};
        let maxAbs = 0;
        let maxSharePercent = 0;
        WEEK_TYPES.forEach((week) => {
            const cells = raw[week];
            const total = cells.reduce((sum, cell) => sum + cell[meta.field], 0);
            rowTotals[week] = total;
            cells.forEach((cell) => {
                const value = cell[meta.field];
                maxAbs = Math.max(maxAbs, value);
                if (total > 0) maxSharePercent = Math.max(maxSharePercent, (value / total) * 100);
            });
        });
        return { raw, rowTotals, maxAbs, maxSharePercent };
    }

    function renderHeatmap(rows) {
        if (!heatmapChart) return;
        const meta = METRICS[state.metric];
        const heatmap = buildHeatmapSummary(rows);
        currentHeatmap = heatmap;
        const chart = $("heatmap-chart");
        if (!rows.length) {
            showChartMessage(heatmapChart, "当前筛选范围暂无热力图数据");
            if (chart) chart.setAttribute("aria-label", "当前筛选范围暂无时间规律热力图数据");
            return;
        }

        const isShare = state.heatmapMode === "row_share";
        const maxValue = isShare
            ? Math.max(heatmap.maxSharePercent, 0.01)
            : Math.max(heatmap.maxAbs, 1);
        const seriesData = [];
        WEEK_TYPES.forEach((week, weekIndex) => {
            const rowTotal = heatmap.rowTotals[week];
            for (let hour = 0; hour < 24; hour += 1) {
                const cell = heatmap.raw[week][hour];
                const value = isShare
                    ? (rowTotal > 0 ? (cell[meta.field] / rowTotal) * 100 : 0)
                    : cell[meta.field];
                const selected = state.detailFilter
                    && state.detailFilter.type === "cell"
                    && state.detailFilter.weekFlag === week
                    && state.detailFilter.hour === hour;
                seriesData.push({
                    value: [hour, weekIndex, value],
                    itemStyle: {
                        borderColor: selected ? "#0f172a" : "#ffffff",
                        borderWidth: selected ? 2.5 : 1.5,
                    },
                });
            }
        });

        const maxLabel = isShare
            ? `${formatDecimal(maxValue)}%`
            : formatMetricValue(maxValue, state.metric);
        heatmapChart.clear();
        heatmapChart.setOption({
            animationDuration: 280,
            animationDurationUpdate: 220,
            tooltip: {
                trigger: "item",
                confine: true,
                backgroundColor: "#ffffff",
                borderColor: "#dbe4ef",
                textStyle: { color: "#1f2937", fontSize: 12 },
                extraCssText: "box-shadow:0 8px 24px rgba(15,23,42,.12);border-radius:8px;",
                formatter: (params) => {
                    const hour = Number(params.value[0]);
                    const week = WEEK_TYPES[Number(params.value[1])];
                    const cell = currentHeatmap.raw[week][hour];
                    const rowTotal = currentHeatmap.rowTotals[week];
                    const share = rowTotal > 0 ? cell[meta.field] / rowTotal : null;
                    return `
                        <div style="font-weight:600;margin-bottom:4px;color:#10233f;">${week} · ${formatHourRange(hour)}</div>
                        <div>订单数：${formatCount(cell.order_cnt)} 单</div>
                        <div>充电量：${formatDecimal(cell.total_kwh)} kWh</div>
                        <div>充电费用：${formatDecimal(cell.total_fee)} 元</div>
                        <div style="margin-top:4px;color:#52657c;">占${week}${meta.label}：${formatPercent(share)}</div>
                    `;
                },
            },
            grid: { left: 76, right: 24, top: 18, height: 190 },
            xAxis: {
                type: "category",
                data: Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0")),
                splitArea: { show: false },
                axisTick: { show: false },
                axisLine: { lineStyle: { color: "#dbe4ef" } },
                axisLabel: { color: "#52657c", fontSize: 11, interval: 0 },
            },
            yAxis: {
                type: "category",
                data: WEEK_TYPES,
                inverse: true,
                splitArea: { show: false },
                axisTick: { show: false },
                axisLine: { show: false },
                axisLabel: { color: "#334155", fontSize: 13 },
            },
            visualMap: {
                type: "continuous",
                min: 0,
                max: maxValue,
                calculable: false,
                orient: "horizontal",
                left: "center",
                bottom: 8,
                text: [maxLabel, "0"],
                textStyle: { color: "#52657c", fontSize: 11 },
                formatter: (value) => (isShare ? `${formatDecimal(value)}%` : formatMetricValue(value, state.metric)),
                inRange: { color: meta.ramp },
            },
            series: [{
                name: meta.label,
                type: "heatmap",
                data: seriesData,
                label: { show: false },
                emphasis: {
                    itemStyle: {
                        borderColor: "#0f172a",
                        borderWidth: 2,
                    },
                },
                progressive: 0,
                animation: false,
            }],
        });
        if (chart) {
            chart.setAttribute(
                "aria-label",
                `工作日与周末24小时${meta.label}热力图，色阶为${isShare ? "行内占比" : "全局绝对值"}，点击格子可筛选下方时段明细。`,
            );
        }
    }

    function buildTrend(rows, granularity) {
        const meta = METRICS[state.metric];
        if (granularity === "month") {
            const months = monthsBetween(state.startDate, state.endDate);
            const totals = new Map(months.map((month) => [month, 0]));
            rows.forEach((row) => {
                const month = String(row.stat_date).slice(0, 7);
                if (totals.has(month)) totals.set(month, totals.get(month) + toNumber(row[meta.field]));
            });
            return months.map((month) => ({
                key: month,
                label: month,
                fullLabel: month,
                value: totals.get(month) || 0,
            }));
        }
        if (granularity === "weekday") {
            const totals = Array.from({ length: 7 }, () => 0);
            rows.forEach((row) => {
                totals[getWeekdayIndex(row.stat_date)] += toNumber(row[meta.field]);
            });
            return WEEKDAY_NAMES.map((label, index) => ({
                key: index,
                label,
                fullLabel: label,
                dayIndex: index,
                value: totals[index],
            }));
        }
        const dates = enumerateDates(state.startDate, state.endDate);
        const totals = new Map(dates.map((date) => [date, 0]));
        rows.forEach((row) => {
            const date = row.stat_date;
            if (totals.has(date)) totals.set(date, totals.get(date) + toNumber(row[meta.field]));
        });
        return dates.map((date) => ({
            key: date,
            label: date.slice(5),
            fullLabel: `${date}（${weekdayName(date)}）`,
            date,
            value: totals.get(date) || 0,
        }));
    }

    function hexToRgba(hex, alpha) {
        const value = parseInt(hex.slice(1), 16);
        const red = (value >> 16) & 255;
        const green = (value >> 8) & 255;
        const blue = value & 255;
        return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
    }

    function renderTrend(rows) {
        if (!trendChart) return;
        const meta = METRICS[state.metric];
        const granularity = state.trendGranularity;
        setText("trend-subtitle", TREND_SUBTITLES[granularity]);
        currentTrend = buildTrend(rows, granularity);
        const chart = $("trend-chart");
        if (!rows.length) {
            showChartMessage(trendChart, "当前筛选范围暂无趋势数据");
            if (chart) chart.setAttribute("aria-label", "当前筛选范围暂无时间趋势数据");
            return;
        }
        const labels = currentTrend.map((item) => item.label);
        const values = currentTrend.map((item) => item.value);
        trendChart.clear();
        trendChart.setOption({
            animationDuration: 280,
            animationDurationUpdate: 220,
            tooltip: {
                trigger: "axis",
                confine: true,
                axisPointer: { type: "line", lineStyle: { color: "#94a3b8", type: "dashed" } },
                backgroundColor: "#ffffff",
                borderColor: "#dbe4ef",
                textStyle: { color: "#1f2937", fontSize: 12 },
                extraCssText: "box-shadow:0 8px 24px rgba(15,23,42,.12);border-radius:8px;",
                formatter: (params) => {
                    const point = Array.isArray(params) ? params[0] : params;
                    if (!point) return "";
                    const item = currentTrend[point.dataIndex];
                    return `
                        <div style="font-weight:600;margin-bottom:4px;color:#10233f;">${escapeHtml(item.fullLabel || item.label)}</div>
                        <div>${meta.label}：${formatMetricValue(point.value, state.metric)} ${meta.unit}</div>
                    `;
                },
            },
            grid: { left: 10, right: 22, top: 22, bottom: 8, containLabel: true },
            xAxis: {
                type: "category",
                data: labels,
                boundaryGap: false,
                axisTick: { show: false },
                axisLine: { lineStyle: { color: "#dbe4ef" } },
                axisLabel: {
                    color: "#52657c",
                    fontSize: 11,
                    interval: granularity === "day" ? "auto" : 0,
                    hideOverlap: true,
                },
            },
            yAxis: {
                type: "value",
                name: meta.unit,
                nameTextStyle: { color: "#64748b", fontSize: 11 },
                axisLabel: { color: "#52657c", fontSize: 11, formatter: formatAxisNumber },
                splitLine: { lineStyle: { color: "#e8eef6" } },
            },
            series: [{
                name: meta.label,
                type: "line",
                data: values,
                smooth: granularity !== "day" ? 0.2 : false,
                showSymbol: granularity !== "day",
                symbol: "circle",
                symbolSize: 7,
                cursor: "pointer",
                lineStyle: { width: 2.5, color: meta.color },
                itemStyle: { color: meta.color, borderColor: "#ffffff", borderWidth: 1.5 },
                areaStyle: {
                    color: new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [
                        { offset: 0, color: hexToRgba(meta.color, 0.2) },
                        { offset: 1, color: hexToRgba(meta.color, 0.02) },
                    ]),
                },
                emphasis: { focus: "series" },
            }],
        });
        if (chart) {
            chart.setAttribute(
                "aria-label",
                `按${granularity === "month" ? "月度" : granularity === "weekday" ? "星期" : "日期"}聚合的${meta.label}趋势折线图，点击数据点可下钻或筛选明细。`,
            );
        }
    }

    function buildPeriodSummaries(rows) {
        const buckets = new Map(
            PERIOD_ORDER.map((period) => [period, {
                timePeriod: period,
                order_cnt: 0,
                total_kwh: 0,
                total_fee: 0,
            }]),
        );
        rows.forEach((row) => {
            const period = row.time_period || "未分类";
            if (!buckets.has(period)) {
                buckets.set(period, {
                    timePeriod: period,
                    order_cnt: 0,
                    total_kwh: 0,
                    total_fee: 0,
                });
            }
            const item = buckets.get(period);
            item.order_cnt += toNumber(row.order_cnt);
            item.total_kwh += toNumber(row.total_kwh);
            item.total_fee += toNumber(row.total_fee);
        });
        const meta = METRICS[state.metric];
        const list = Array.from(buckets.values());
        const total = list.reduce((sum, item) => sum + item[meta.field], 0);
        return list.map((item) => ({
            ...item,
            total,
            share: total > 0 ? item[meta.field] / total : null,
        }));
    }

    function renderPeriodChart(rows) {
        if (!periodChart) return;
        const meta = METRICS[state.metric];
        currentPeriods = buildPeriodSummaries(rows);
        const chart = $("period-chart");
        if (!rows.length) {
            showChartMessage(periodChart, "当前筛选范围暂无固定时段数据");
            if (chart) chart.setAttribute("aria-label", "当前筛选范围暂无固定时段数据");
            return;
        }
        const isPeriodFilter = state.detailFilter && state.detailFilter.type === "period";
        const data = currentPeriods.map((item) => {
            const selected = isPeriodFilter && state.detailFilter.timePeriod === item.timePeriod;
            return {
                value: item[meta.field],
                itemStyle: {
                    color: selected ? "#0f172a" : meta.color,
                    opacity: isPeriodFilter && !selected ? 0.45 : 1,
                    borderRadius: [0, 4, 4, 0],
                },
            };
        });
        periodChart.clear();
        periodChart.setOption({
            animationDuration: 280,
            animationDurationUpdate: 220,
            tooltip: {
                trigger: "axis",
                axisPointer: { type: "shadow" },
                confine: true,
                backgroundColor: "#ffffff",
                borderColor: "#dbe4ef",
                textStyle: { color: "#1f2937", fontSize: 12 },
                extraCssText: "box-shadow:0 8px 24px rgba(15,23,42,.12);border-radius:8px;",
                formatter: (params) => {
                    const point = Array.isArray(params) ? params[0] : params;
                    if (!point) return "";
                    const item = currentPeriods[point.dataIndex];
                    return `
                        <div style="font-weight:600;margin-bottom:4px;color:#10233f;">${escapeHtml(item.timePeriod)}</div>
                        <div>${meta.label}：${formatMetricValue(item[meta.field], state.metric)} ${meta.unit}</div>
                        <div>占当前范围：${formatPercent(item.share)}</div>
                        <div style="margin-top:4px;color:#52657c;">订单数 ${formatCount(item.order_cnt)} 单 · 电量 ${formatDecimal(item.total_kwh)} kWh · 费用 ${formatDecimal(item.total_fee)} 元</div>
                    `;
                },
            },
            grid: { left: 10, right: 66, top: 12, bottom: 8, containLabel: true },
            xAxis: {
                type: "value",
                axisLabel: { color: "#52657c", fontSize: 11, formatter: formatAxisNumber },
                splitLine: { lineStyle: { color: "#e8eef6" } },
            },
            yAxis: {
                type: "category",
                inverse: true,
                data: currentPeriods.map((item) => item.timePeriod),
                axisTick: { show: false },
                axisLine: { show: false },
                axisLabel: { color: "#334155", fontSize: 12 },
            },
            series: [{
                name: meta.label,
                type: "bar",
                barMaxWidth: 22,
                cursor: "pointer",
                data,
                label: {
                    show: true,
                    position: "right",
                    color: "#475569",
                    fontSize: 11,
                    formatter: (params) => {
                        const item = currentPeriods[params.dataIndex];
                        return formatPercent(item.share, 1);
                    },
                },
                emphasis: { itemStyle: { color: "#0f172a" } },
            }],
        });
        if (chart) {
            chart.setAttribute(
                "aria-label",
                `凌晨低谷、早高峰、日间平峰、晚高峰、夜间五个固定时段的${meta.label}条形图，点击柱条可筛选下方明细。`,
            );
        }
    }

    function applyDetailFilter(rows) {
        const filter = state.detailFilter;
        if (!filter) return rows;
        if (filter.type === "cell") {
            return rows.filter(
                (row) => row.week_flag === filter.weekFlag && Number(row.start_hour) === filter.hour,
            );
        }
        if (filter.type === "period") {
            return rows.filter((row) => row.time_period === filter.timePeriod);
        }
        if (filter.type === "weekday") {
            return rows.filter((row) => getWeekdayIndex(row.stat_date) === filter.day);
        }
        return rows;
    }

    function compareDateTimeDesc(left, right) {
        return String(right.stat_date).localeCompare(String(left.stat_date))
            || Number(right.start_hour) - Number(left.start_hour);
    }

    function compareDateTimeAsc(left, right) {
        return String(left.stat_date).localeCompare(String(right.stat_date))
            || Number(left.start_hour) - Number(right.start_hour);
    }

    function sortRecords(rows) {
        const list = [...rows];
        const compareMetric = (field) => (left, right) => (
            toNumber(right[field]) - toNumber(left[field]) || compareDateTimeDesc(left, right)
        );
        if (state.tableSort === "datetime_asc") return list.sort(compareDateTimeAsc);
        if (state.tableSort === "orders_desc") return list.sort(compareMetric("order_cnt"));
        if (state.tableSort === "kwh_desc") return list.sort(compareMetric("total_kwh"));
        if (state.tableSort === "fee_desc") return list.sort(compareMetric("total_fee"));
        return list.sort(compareDateTimeDesc);
    }

    function renderActiveFilter() {
        const box = $("time-active-filter");
        if (!box) return;
        if (!state.detailFilter) {
            box.hidden = true;
            setText("time-active-filter-label", "");
            return;
        }
        box.hidden = false;
        setText("time-active-filter-label", describeFilter(state.detailFilter));
    }

    function renderPagination(totalPages, page, total) {
        const prev = $("time-prev-page");
        const next = $("time-next-page");
        const pages = $("time-pagination-pages");
        if (prev) prev.disabled = total === 0 || page <= 1;
        if (next) next.disabled = total === 0 || page >= totalPages;
        if (!pages) return;
        if (total === 0) {
            pages.innerHTML = "";
            return;
        }
        const numbers = [];
        const add = (number) => {
            if (number >= 1 && number <= totalPages && !numbers.includes(number)) numbers.push(number);
        };
        add(1);
        for (let number = page - 2; number <= page + 2; number += 1) add(number);
        add(totalPages);
        numbers.sort((left, right) => left - right);
        const parts = [];
        numbers.forEach((number, index) => {
            if (index > 0 && number - numbers[index - 1] > 1) {
                parts.push('<span class="time-pagination-ellipsis" aria-hidden="true">…</span>');
            }
            const active = number === page;
            parts.push(
                `<button type="button" data-page="${number}" class="${active ? "is-active" : ""}" ${active ? 'aria-current="page"' : ""} aria-label="第 ${number} 页">${number}</button>`,
            );
        });
        pages.innerHTML = parts.join("");
    }

    function renderTable(rows) {
        const filtered = applyDetailFilter(rows);
        const sorted = sortRecords(filtered);
        const total = sorted.length;
        const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
        state.page = Math.min(Math.max(1, state.page), totalPages);
        const start = (state.page - 1) * state.pageSize;
        const pageRecords = sorted.slice(start, start + state.pageSize);
        const body = $("time-table-body");

        if (body) {
            if (!pageRecords.length) {
                body.innerHTML = '<tr><td colspan="11" class="table-status">当前筛选下暂无小时明细；可清除明细筛选或调整日期范围后重试。</td></tr>';
            } else {
                body.innerHTML = pageRecords.map((row) => {
                    const key = getRecordKey(row);
                    const hourRange = formatHourRange(row.start_hour);
                    const weekClass = row.week_flag === "周末" ? "is-weekend" : "is-weekday";
                    return `
                        <tr data-record-key="${escapeHtml(key)}">
                            <td class="time-date-cell"><strong>${escapeHtml(row.stat_date)}</strong><small>${weekdayName(row.stat_date)}</small></td>
                            <td><span class="time-week-badge ${weekClass}">${escapeHtml(row.week_flag)}</span></td>
                            <td>${hourRange}</td>
                            <td>${escapeHtml(row.time_period)}</td>
                            <td>${formatCount(row.order_cnt)}</td>
                            <td>${formatDecimal(row.total_kwh)}</td>
                            <td>${formatDecimal(row.total_fee)}</td>
                            <td>${formatDecimal(row.avg_hours)}</td>
                            <td>${formatDecimal(row.kwh_per_order)}</td>
                            <td>${formatDecimal(row.fee_per_order)}</td>
                            <td><button type="button" class="time-view-btn" data-view-record="${escapeHtml(key)}" aria-label="查看 ${escapeHtml(row.stat_date)} ${hourRange} 小时详情">查看</button></td>
                        </tr>
                    `;
                }).join("");
            }
        }

        if (total === 0) {
            setText("time-table-meta", "暂无符合条件的记录");
        } else {
            setText(
                "time-table-meta",
                `第 ${formatCount(start + 1)}–${formatCount(Math.min(start + state.pageSize, total))} 条，共 ${formatCount(total)} 条`,
            );
        }
        setText(
            "time-result-count",
            state.detailFilter
                ? `筛选后 ${formatCount(total)} 条 · 当前范围 ${formatCount(rows.length)} 条`
                : `共 ${formatCount(total)} 条记录`,
        );
        renderPagination(totalPages, state.page, total);
        renderActiveFilter();
    }

    function ratioOrNull(part, total) {
        return total > 0 ? part / total : null;
    }

    function renderDrawer(row) {
        const date = row.stat_date;
        const hourRange = formatHourRange(row.start_hour);
        const weekday = weekdayName(date);
        const dayRows = state.rows.filter((item) => item.stat_date === date);
        const dayOrders = sumField(dayRows, "order_cnt");
        const dayKwh = sumField(dayRows, "total_kwh");
        const dayFee = sumField(dayRows, "total_fee");
        const orderShare = ratioOrNull(toNumber(row.order_cnt), dayOrders);
        const kwhShare = ratioOrNull(toNumber(row.total_kwh), dayKwh);
        const feeShare = ratioOrNull(toNumber(row.total_fee), dayFee);
        const shareWidth = (share) => `${Math.max(0, Math.min(100, (share || 0) * 100)).toFixed(2)}%`;

        setText("time-drawer-title", `${date} · ${weekday} · ${hourRange}`);
        setText("time-drawer-subtitle", `${row.week_flag} · 固定时段：${row.time_period}`);
        const body = $("time-drawer-body");
        if (!body) return;
        body.innerHTML = `
            <section class="time-drawer-section">
                <div class="time-drawer-section-head">
                    <h3>当前小时</h3>
                    <span>ADS 小时级口径</span>
                </div>
                <div class="time-detail-metrics">
                    <div class="time-detail-metric"><span>订单数</span><strong>${formatCount(row.order_cnt)}<small>单</small></strong></div>
                    <div class="time-detail-metric"><span>充电量</span><strong>${formatDecimal(row.total_kwh)}<small>kWh</small></strong></div>
                    <div class="time-detail-metric"><span>充电费用</span><strong>${formatDecimal(row.total_fee)}<small>元</small></strong></div>
                    <div class="time-detail-metric"><span>平均充电时长</span><strong>${formatDecimal(row.avg_hours)}<small>小时/单</small></strong></div>
                    <div class="time-detail-metric"><span>单均电量</span><strong>${formatDecimal(row.kwh_per_order)}<small>kWh/单</small></strong></div>
                    <div class="time-detail-metric"><span>单均费用</span><strong>${formatDecimal(row.fee_per_order)}<small>元/单</small></strong></div>
                </div>
            </section>
            <section class="time-drawer-section">
                <div class="time-drawer-section-head">
                    <h3>占当日规模</h3>
                    <span>同一日期全部小时</span>
                </div>
                <div class="time-day-share-list">
                    <div class="time-day-share-row">
                        <div class="time-day-share-head"><span>订单数 ${formatCount(row.order_cnt)} / ${formatCount(dayOrders)} 单</span><strong>${formatPercent(orderShare, 1)}</strong></div>
                        <div class="time-day-share-track"><div class="time-day-share-fill" style="width:${shareWidth(orderShare)};"></div></div>
                    </div>
                    <div class="time-day-share-row">
                        <div class="time-day-share-head"><span>充电量 ${formatDecimal(row.total_kwh)} / ${formatDecimal(dayKwh)} kWh</span><strong>${formatPercent(kwhShare, 1)}</strong></div>
                        <div class="time-day-share-track"><div class="time-day-share-fill is-kwh" style="width:${shareWidth(kwhShare)};"></div></div>
                    </div>
                    <div class="time-day-share-row">
                        <div class="time-day-share-head"><span>充电费用 ${formatDecimal(row.total_fee)} / ${formatDecimal(dayFee)} 元</span><strong>${formatPercent(feeShare, 1)}</strong></div>
                        <div class="time-day-share-track"><div class="time-day-share-fill is-fee" style="width:${shareWidth(feeShare)};"></div></div>
                    </div>
                </div>
            </section>
            <p class="panel-footnote">平均充电时长沿用 ADS 按订单汇总的原始口径；单均电量 = 总充电量 ÷ 订单数，单均费用 = 总费用 ÷ 订单数。占当日规模以当前 ADS 中同一日期的全部小时记录为分母。</p>
        `;
    }

    function resolveFocusTrigger(trigger) {
        const candidate = trigger && typeof trigger.closest === "function" ? trigger.closest("button") : null;
        if (candidate) return candidate;
        if (document.activeElement instanceof HTMLElement && !$("time-drawer").contains(document.activeElement)) {
            return document.activeElement;
        }
        return null;
    }

    function openDrawer(key, trigger) {
        const row = getRecordByKey(key);
        if (!row) return;
        const page = document.querySelector(".time-page");
        const drawer = $("time-drawer");
        const backdrop = $("time-drawer-backdrop");
        if (!drawer || !backdrop) return;
        lastDrawerTrigger = resolveFocusTrigger(trigger);
        state.drawerKey = key;
        renderDrawer(row);
        if (page) page.setAttribute("inert", "");
        drawer.hidden = false;
        backdrop.hidden = false;
        document.body.classList.add("drawer-open");
        const closeButton = $("time-drawer-close");
        if (closeButton) closeButton.focus();
        else drawer.focus();
        announce(`已打开 ${row.stat_date} ${formatHourRange(row.start_hour)} 小时详情`);
    }

    function closeDrawer(restoreFocus = true) {
        const drawer = $("time-drawer");
        const backdrop = $("time-drawer-backdrop");
        const page = document.querySelector(".time-page");
        if (!drawer || drawer.hidden) return;
        drawer.hidden = true;
        if (backdrop) backdrop.hidden = true;
        if (page) page.removeAttribute("inert");
        document.body.classList.remove("drawer-open");
        state.drawerKey = null;
        const trigger = lastDrawerTrigger;
        lastDrawerTrigger = null;
        if (restoreFocus && trigger && document.contains(trigger)) trigger.focus();
    }

    function handleDrawerKeydown(event) {
        const drawer = $("time-drawer");
        if (!drawer || drawer.hidden) return;
        if (event.key === "Escape") {
            event.preventDefault();
            closeDrawer(true);
            return;
        }
        if (event.key !== "Tab") return;
        const focusable = Array.from(
            drawer.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
        ).filter((element) => element.offsetParent !== null || element === document.activeElement);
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

    function setDetailFilter(filter, message) {
        state.detailFilter = filter;
        state.page = 1;
        renderAll();
        scrollToRecords();
        announce(message);
    }

    function drillToMonth(monthKey) {
        const monthStart = `${monthKey}-01`;
        const monthEnd = lastDayOfMonth(monthKey);
        const start = monthStart < state.startDate ? state.startDate : monthStart;
        const end = monthEnd > state.endDate ? state.endDate : monthEnd;
        if (start > end) return;
        state.startDate = start;
        state.endDate = end;
        state.trendGranularity = "day";
        state.detailFilter = null;
        state.page = 1;
        renderAll();
        announce(`已下钻至 ${monthKey}，日期范围 ${start} 至 ${end}`);
    }

    function drillToDay(date) {
        state.startDate = date;
        state.endDate = date;
        state.detailFilter = null;
        state.page = 1;
        renderAll();
        announce(`日期范围已收窄到 ${date}`);
    }

    function handleDateChange(event) {
        if (!state.loaded) return;
        const input = event.target;
        let start = normalizeDateString($("time-start-date").value) || state.minDate;
        let end = normalizeDateString($("time-end-date").value) || state.maxDate;
        start = clampDate(start, state.minDate, state.maxDate);
        end = clampDate(end, state.minDate, state.maxDate);
        if (start > end) {
            if (input.id === "time-start-date") end = start;
            else start = end;
        }
        state.startDate = start;
        state.endDate = end;
        state.detailFilter = null;
        state.page = 1;
        renderAll();
        announce(`日期范围已更新为 ${start} 至 ${end}`);
    }

    function resetFilters() {
        state.startDate = state.minDate;
        state.endDate = state.maxDate;
        state.weekType = "";
        state.metric = "order";
        state.heatmapMode = "absolute";
        state.trendGranularity = "month";
        state.detailFilter = null;
        state.tableSort = "datetime_desc";
        state.pageSize = 20;
        state.page = 1;
        renderAll();
        announce("已重置时间规律筛选");
    }

    function renderAll() {
        if (!state.loaded) return;
        const dateRows = getDateScopedRows();
        const rows = state.weekType
            ? dateRows.filter((row) => row.week_flag === state.weekType)
            : dateRows;
        const kpis = computeKpis(rows, dateRows);
        syncControls();
        renderScope(rows);
        renderKpis(kpis);
        renderHeatmap(rows);
        renderTrend(rows);
        renderPeriodChart(rows);
        renderTable(rows);
    }

    function bindEvents() {
        $("time-week-filter")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-week]");
            if (!button || !state.loaded) return;
            state.weekType = button.dataset.week || "";
            state.detailFilter = null;
            state.page = 1;
            renderAll();
            announce(`日期类型已切换为${state.weekType || "全部日期"}`);
        });
        $("time-metric")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-time-metric]");
            if (!button || !state.loaded) return;
            state.metric = button.dataset.timeMetric;
            renderAll();
        });
        $("heatmap-mode")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-heatmap-mode]");
            if (!button || !state.loaded) return;
            state.heatmapMode = button.dataset.heatmapMode;
            renderAll();
        });
        $("trend-granularity")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-granularity]");
            if (!button || !state.loaded) return;
            state.trendGranularity = button.dataset.granularity;
            renderAll();
        });
        $("time-start-date")?.addEventListener("change", handleDateChange);
        $("time-end-date")?.addEventListener("change", handleDateChange);
        $("time-reset")?.addEventListener("click", () => {
            if (state.loaded) resetFilters();
        });
        $("time-sort")?.addEventListener("change", (event) => {
            state.tableSort = event.target.value;
            state.page = 1;
            renderAll();
        });
        $("time-page-size")?.addEventListener("change", (event) => {
            state.pageSize = Number(event.target.value) || 20;
            state.page = 1;
            renderAll();
        });
        $("time-prev-page")?.addEventListener("click", () => {
            if (state.page <= 1) return;
            state.page -= 1;
            renderAll();
        });
        $("time-next-page")?.addEventListener("click", () => {
            state.page += 1;
            renderAll();
        });
        $("time-pagination-pages")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-page]");
            if (!button) return;
            state.page = Number(button.dataset.page) || 1;
            renderAll();
        });
        $("time-clear-detail-filter")?.addEventListener("click", () => {
            if (!state.detailFilter) return;
            state.detailFilter = null;
            state.page = 1;
            renderAll();
            announce("已清除明细筛选");
        });
        $("time-table-body")?.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-view-record]");
            if (button) {
                openDrawer(button.dataset.viewRecord, button);
                return;
            }
            const row = event.target.closest("tr[data-record-key]");
            if (!row) return;
            const rowButton = row.querySelector("button[data-view-record]");
            openDrawer(row.dataset.recordKey, rowButton || row);
        });
        $("time-drawer-close")?.addEventListener("click", () => closeDrawer(true));
        $("time-drawer-backdrop")?.addEventListener("click", () => closeDrawer(true));
        document.addEventListener("keydown", handleDrawerKeydown);
        window.addEventListener("resize", handleResize);
    }

    function bindChartEvents() {
        heatmapChart?.on("click", (params) => {
            if (!params || !Array.isArray(params.value)) return;
            const hour = Number(params.value[0]);
            const weekFlag = WEEK_TYPES[Number(params.value[1])];
            if (!weekFlag || !Number.isInteger(hour) || hour < 0 || hour > 23) return;
            setDetailFilter(
                { type: "cell", weekFlag, hour },
                `已筛选${weekFlag} ${formatHourRange(hour)} 明细`,
            );
        });
        trendChart?.on("click", (params) => {
            if (!params || params.dataIndex == null) return;
            const item = currentTrend[params.dataIndex];
            if (!item) return;
            if (state.trendGranularity === "month") drillToMonth(item.key);
            else if (state.trendGranularity === "weekday") {
                setDetailFilter(
                    { type: "weekday", day: item.dayIndex },
                    `已筛选${item.label}明细`,
                );
            } else if (state.trendGranularity === "day") drillToDay(item.date);
        });
        periodChart?.on("click", (params) => {
            if (!params || params.dataIndex == null) return;
            const item = currentPeriods[params.dataIndex];
            if (!item) return;
            setDetailFilter(
                { type: "period", timePeriod: item.timePeriod },
                `已筛选${item.timePeriod}时段明细`,
            );
        });
    }

    function handleResize() {
        if (resizeFrame) return;
        resizeFrame = window.requestAnimationFrame(() => {
            resizeFrame = 0;
            [heatmapChart, trendChart, periodChart].forEach((chart) => {
                if (chart) chart.resize();
            });
        });
    }

    function showChartInitError(message) {
        ["heatmap-chart", "trend-chart", "period-chart"].forEach((id) => {
            const container = $(id);
            if (container) container.innerHTML = `<div class="time-chart-error">${message}</div>`;
        });
    }

    function initCharts() {
        if (!window.echarts) {
            showChartInitError("图表组件加载失败，KPI 与时段明细仍可正常查看。");
            return false;
        }
        try {
            heatmapChart = window.echarts.init($("heatmap-chart"), null, { renderer: "canvas" });
            trendChart = window.echarts.init($("trend-chart"), null, { renderer: "canvas" });
            periodChart = window.echarts.init($("period-chart"), null, { renderer: "canvas" });
            return true;
        } catch (error) {
            [heatmapChart, trendChart, periodChart].forEach((chart) => {
                if (chart) chart.dispose();
            });
            heatmapChart = null;
            trendChart = null;
            periodChart = null;
            showChartInitError("图表初始化失败，KPI 与时段明细仍可正常查看。");
            console.error("初始化时间规律图表失败", error);
            return false;
        }
    }

    function showLoadError(error) {
        console.error("加载时间规律数据失败", error);
        state.loaded = false;
        const box = $("time-load-error");
        if (box) {
            box.hidden = false;
            box.textContent = "时间规律数据加载失败，请确认 charger_ads.ads_time_pattern 已有数据后刷新重试。";
        }
        setText("time-heading-note", "加载失败");
        setText("time-scope-range", "当前范围：加载失败");
        setText("time-scope-scale", "规模参考：--");
        ["kpi-peak-slot", "kpi-peak-share", "kpi-top4-share", "kpi-active-avg", "kpi-active-days", "kpi-weekend-share"]
            .forEach((id) => setText(id, "--"));
        showChartMessage(heatmapChart, "时间规律数据加载失败，请稍后重试");
        showChartMessage(trendChart, "时间规律数据加载失败，请稍后重试");
        showChartMessage(periodChart, "时间规律数据加载失败，请稍后重试");
        const body = $("time-table-body");
        if (body) body.innerHTML = '<tr><td colspan="11" class="table-status">时间规律数据加载失败，请稍后重试。</td></tr>';
        setText("time-result-count", "加载失败");
        setText("time-table-meta", "加载失败");
        const pages = $("time-pagination-pages");
        if (pages) pages.innerHTML = "";
        const prev = $("time-prev-page");
        const next = $("time-next-page");
        if (prev) prev.disabled = true;
        if (next) next.disabled = true;
        const activeFilter = $("time-active-filter");
        if (activeFilter) activeFilter.hidden = true;
        syncControls();
    }

    async function fetchJson(url) {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 12000);
        try {
            const response = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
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
            return await response.json();
        } finally {
            window.clearTimeout(timeout);
        }
    }

    async function loadData() {
        try {
            const payload = await fetchJson(API_URL);
            const rows = Array.isArray(payload.rows) ? payload.rows : [];
            state.rows = rows;
            const dates = rows.map((row) => row.stat_date).filter(Boolean).sort();
            if (dates.length) {
                state.minDate = dates[0];
                state.maxDate = dates[dates.length - 1];
            } else {
                const today = new Date().toISOString().slice(0, 10);
                state.minDate = today;
                state.maxDate = today;
            }
            state.startDate = state.minDate;
            state.endDate = state.maxDate;
            state.detailFilter = null;
            state.page = 1;
            state.loaded = true;
            renderAll();
        } catch (error) {
            showLoadError(error);
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        bindEvents();
        if (initCharts()) {
            bindChartEvents();
            showChartMessage(heatmapChart, "正在加载时间规律数据...");
            showChartMessage(trendChart, "正在加载时间规律数据...");
            showChartMessage(periodChart, "正在加载时间规律数据...");
        }
        syncControls();
        loadData();
    });
})();
