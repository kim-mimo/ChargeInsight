(() => {
    "use strict";

    const OVERVIEW_API = "/api/station-resource/overview";

    const FACILITY_META = {
        1: { code: 1, name: "交流电", color: "#64748b" },
        2: { code: 2, name: "直流电", color: "#0f766e" },
        3: { code: 3, name: "交直流一体", color: "#1d4ed8" },
        4: { code: 4, name: "其他类", color: "#b45309" },
    };

    const FACILITY_ORDER = [1, 2, 3, 4];

    const METRICS = {
        station_cnt: { label: "站点数", unit: "个" },
        device_total: { label: "设备数", unit: "台" },
    };

    const MATRIX_METRICS = {
        station_cnt: { label: "站点数", unit: "个" },
        device_total: { label: "设备数", unit: "台" },
        device_share: { label: "设备占比", unit: "%" },
    };

    const CHART_IDS = {
        district: "resource-district-chart",
        type: "resource-type-chart",
        matrix: "resource-matrix-chart",
    };

    const STRUCTURE_TARGETS = [
        "resource-overview",
        "resource-region-section",
        "resource-type-section",
    ];

    const state = {
        rows: [],
        loaded: false,
        district: "",
        facilityType: "",
        districtMetric: "station_cnt",
        typeMetric: "station_cnt",
        matrixMetric: "station_cnt",
        charts: { district: null, type: null, matrix: null },
        chartErrors: {},
        chartResizeFrame: null,
        scrollTicking: false,
    };

    const intFmt = new Intl.NumberFormat("zh-CN");
    const decFmt = new Intl.NumberFormat("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const $ = (id) => document.getElementById(id);

    function toNumber(value) {
        const number = Number(value);
        return Number.isFinite(number) ? number : 0;
    }

    function formatCount(value) {
        if (value === null || value === undefined || value === "") return "--";
        const number = Number(value);
        return Number.isFinite(number) ? intFmt.format(number) : "--";
    }

    function formatDecimal(value) {
        if (value === null || value === undefined || value === "") return "--";
        const number = Number(value);
        return Number.isFinite(number) ? decFmt.format(number) : "--";
    }

    function formatPercent(value) {
        return `${formatDecimal(value)}%`;
    }

    function facilityMeta(code) {
        const key = String(code);
        return FACILITY_META[key] || { code: key, name: `类型${key || "--"}`, color: "#64748b" };
    }

    function escapeHtml(value) {
        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function setText(id, text) {
        const element = $(id);
        if (element) element.textContent = text;
    }

    function setPressed(container, attribute, activeValue) {
        if (!container) return;
        container.querySelectorAll("button").forEach((button) => {
            const active = String(button.dataset[attribute] || "") === String(activeValue);
            button.classList.toggle("active", active);
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", active ? "true" : "false");
        });
    }

    function positionFacilityIndicator() {
        const container = $("resource-facility-filter");
        if (!container) return;
        const active = container.querySelector(".resource-seg-btn.is-active");
        if (!active) return;
        const containerRect = container.getBoundingClientRect();
        const activeRect = active.getBoundingClientRect();
        if (!activeRect.width) return;
        container.style.setProperty("--seg-indicator-x", `${activeRect.left - containerRect.left}px`);
        container.style.setProperty("--seg-indicator-width", `${activeRect.width}px`);
        container.classList.add("is-indicator-ready");
    }

    function filteredRows() {
        return state.rows.filter((row) => {
            if (state.district && row.district !== state.district) return false;
            if (state.facilityType && String(row.facility_type) !== String(state.facilityType)) return false;
            return true;
        });
    }

    function summarize(rows) {
        let stations = 0;
        let devices = 0;
        let locations = 0;
        const districts = new Set();
        rows.forEach((row) => {
            stations += toNumber(row.station_cnt);
            devices += toNumber(row.device_total);
            locations += toNumber(row.location_cnt);
            if (row.district) districts.add(row.district);
        });
        return {
            stations,
            devices,
            locations,
            districtCount: districts.size,
            avgDevices: stations > 0 ? devices / stations : null,
        };
    }

    function topDistrictByDevices(rows) {
        const byDistrict = new Map();
        rows.forEach((row) => {
            const key = row.district || "未知";
            if (!byDistrict.has(key)) {
                byDistrict.set(key, { district: key, devices: 0, stations: 0 });
            }
            const entry = byDistrict.get(key);
            entry.devices += toNumber(row.device_total);
            entry.stations += toNumber(row.station_cnt);
        });
        const sorted = Array.from(byDistrict.values()).sort((left, right) => {
            return right.devices - left.devices
                || right.stations - left.stations
                || left.district.localeCompare(right.district, "zh-CN");
        });
        return sorted.length ? sorted[0] : null;
    }

    function renderHeading() {
        const totals = summarize(state.rows);
        setText(
            "resource-heading-note",
            `${formatCount(totals.stations)} 个站点 · ${formatCount(totals.devices)} 台设备 · ${formatCount(totals.locations)} 个地址`
        );
    }

    function renderScopeSummary() {
        const rows = filteredRows();
        const totals = summarize(rows);
        const districtName = state.district || "全部行政区";
        const typeName = state.facilityType
            ? facilityMeta(state.facilityType).name
            : "全部设施类型";
        setText("resource-scope-range", `${districtName} · ${typeName} · 全周期快照`);
        setText(
            "resource-scope-scale",
            `${formatCount(totals.stations)} 个站点 · ${formatCount(totals.devices)} 台设备 · ${formatCount(totals.locations)} 个地址`
        );
    }

    function renderKpis() {
        const rows = filteredRows();
        const totals = summarize(rows);
        const top = topDistrictByDevices(rows);
        setText("resource-kpi-stations", formatCount(totals.stations));
        setText("resource-kpi-devices", formatCount(totals.devices));
        setText("resource-kpi-avg-devices", formatDecimal(totals.avgDevices));
        setText("resource-kpi-districts", formatCount(totals.districtCount));
        setText("resource-kpi-locations", formatCount(totals.locations));
        setText("resource-kpi-top-district", top ? top.district : "--");
        const topNote = $("resource-top-district-note");
        if (topNote) {
            topNote.textContent = top
                ? `设备 ${formatCount(top.devices)} 台 · ${formatCount(top.stations)} 个站点`
                : "当前筛选下暂无数据";
        }
    }

    function syncFilterControls() {
        const districtSelect = $("resource-district-filter");
        if (districtSelect) districtSelect.value = state.district;
        setPressed($("resource-facility-filter"), "facilityFilter", state.facilityType);
        positionFacilityIndicator();
        const resetButton = $("resource-reset-btn");
        if (resetButton) {
            resetButton.disabled = !state.loaded || (!state.district && !state.facilityType);
        }
    }

    function setFilterControlsEnabled(enabled) {
        const districtSelect = $("resource-district-filter");
        if (districtSelect) districtSelect.disabled = !enabled;
        const facilityContainer = $("resource-facility-filter");
        if (facilityContainer) {
            facilityContainer.querySelectorAll(".resource-seg-btn").forEach((button) => {
                button.disabled = !enabled;
            });
        }
        setPressed(facilityContainer, "facilityFilter", state.facilityType);
        positionFacilityIndicator();
        const resetButton = $("resource-reset-btn");
        if (resetButton) {
            resetButton.disabled = !enabled || (!state.district && !state.facilityType);
        }
    }

    function showLoadError(message) {
        const errorElement = $("resource-load-error");
        if (errorElement) {
            errorElement.hidden = false;
            errorElement.textContent = message;
        }
        setText("resource-heading-note", "资源快照加载失败");
        setText("resource-scope-range", "当前范围：暂无数据");
        setText("resource-scope-scale", "请确认 charger_ads.ads_station_resource 与 Flask 接口状态");
        ["resource-kpi-stations", "resource-kpi-devices", "resource-kpi-avg-devices",
            "resource-kpi-districts", "resource-kpi-locations", "resource-kpi-top-district"]
            .forEach((id) => setText(id, "--"));
        const topNote = $("resource-top-district-note");
        if (topNote) topNote.textContent = "暂无数据";
    }

    function populateDistrictFilter() {
        const districtSelect = $("resource-district-filter");
        if (!districtSelect) return;
        const districts = Array.from(
            new Set(state.rows.map((row) => row.district).filter(Boolean))
        ).sort((left, right) => left.localeCompare(right, "zh-CN"));
        districtSelect.innerHTML = "";
        const allOption = document.createElement("option");
        allOption.value = "";
        allOption.textContent = "全部行政区";
        districtSelect.appendChild(allOption);
        districts.forEach((district) => {
            const option = document.createElement("option");
            option.value = district;
            option.textContent = district;
            districtSelect.appendChild(option);
        });
    }

    function resizeCharts() {
        Object.values(state.charts).forEach((chart) => {
            if (chart && typeof chart.resize === "function") {
                try {
                    chart.resize();
                } catch (error) {
                    // 图表正在隐藏或销毁时 resize 可能失败，下一次显示时会重新调整。
                }
            }
        });
    }

    function showChartError(key, message) {
        const element = $(CHART_IDS[key]);
        if (!element) return;
        state.charts[key] = null;
        if (state.chartErrors[key]) return;
        state.chartErrors[key] = true;
        element.innerHTML = "";
        element.classList.add("chart-error");
        const paragraph = document.createElement("p");
        paragraph.textContent = message;
        element.appendChild(paragraph);
    }

    function initCharts() {
        if (!window.echarts) {
            showChartError("district", "图表组件未加载，无法绘制行政区对比图。");
            showChartError("type", "图表组件未加载，无法绘制设施类型构成图。");
            showChartError("matrix", "图表组件未加载，无法绘制区域 × 设施矩阵图。");
            return;
        }
        Object.entries(CHART_IDS).forEach(([key, id]) => {
            if (state.charts[key]) return;
            const element = $(id);
            if (!element) return;
            try {
                const chart = window.echarts.init(element);
                state.charts[key] = chart;
                if (key === "district") {
                    chart.off("click");
                    chart.on("click", (params) => {
                        if (!params.data || !params.data.district) return;
                        const district = params.data.district;
                        state.district = state.district === district ? "" : district;
                        applyFilterChange();
                    });
                } else if (key === "type") {
                    chart.off("click");
                    chart.on("click", (params) => {
                        if (!params.data || !params.data.facilityType) return;
                        const facilityType = String(params.data.facilityType);
                        state.facilityType = String(state.facilityType) === facilityType ? "" : facilityType;
                        applyFilterChange();
                    });
                } else {
                    chart.off("click");
                    chart.on("click", (params) => {
                        if (!params.data || !params.data.district || !params.data.facilityType) return;
                        const district = params.data.district;
                        const facilityType = String(params.data.facilityType);
                        const sameCell = state.district === district
                            && String(state.facilityType) === facilityType;
                        state.district = sameCell ? "" : district;
                        state.facilityType = sameCell ? "" : facilityType;
                        applyFilterChange();
                    });
                }
            } catch (error) {
                showChartError(key, "图表初始化失败，请刷新页面重试。");
            }
        });
    }

    function setEmptyChartGraphic(chart, message) {
        chart.setOption(
            {
                graphic: [{
                    type: "text",
                    left: "center",
                    top: "middle",
                    style: { text: message, fill: "#64748b", fontSize: 13, fontWeight: 400 },
                }],
            },
            true
        );
    }

    function districtChartRows() {
        return state.rows.filter((row) => {
            if (state.facilityType && String(row.facility_type) !== String(state.facilityType)) return false;
            return true;
        });
    }

    function buildDistrictOption(rows) {
        const metric = state.districtMetric;
        const meta = METRICS[metric];
        const byDistrict = new Map();
        rows.forEach((row) => {
            const key = row.district || "未知";
            if (!byDistrict.has(key)) {
                byDistrict.set(key, {
                    district: key,
                    station_cnt: 0,
                    device_total: 0,
                    location_cnt: 0,
                });
            }
            const entry = byDistrict.get(key);
            entry.station_cnt += toNumber(row.station_cnt);
            entry.device_total += toNumber(row.device_total);
            entry.location_cnt += toNumber(row.location_cnt);
        });
        const list = Array.from(byDistrict.values()).sort((left, right) => {
            return right[metric] - left[metric]
                || right.device_total - left.device_total
                || left.district.localeCompare(right.district, "zh-CN");
        });
        const baseColor = state.district ? "#93c5fd" : "#2563eb";
        const data = list.map((item) => ({
            district: item.district,
            station_cnt: item.station_cnt,
            device_total: item.device_total,
            location_cnt: item.location_cnt,
            value: item[metric],
            itemStyle: {
                color: item.district === state.district ? "#0f2747" : baseColor,
            },
        }));
        return {
            animationDuration: 420,
            animationEasing: "cubicOut",
            grid: { left: 76, right: 64, top: 8, bottom: 26 },
            tooltip: {
                trigger: "axis",
                axisPointer: { type: "shadow" },
                confine: true,
                formatter: (params) => {
                    const item = Array.isArray(params) ? params[0] : params;
                    if (!item || !item.data) return "";
                    const data = item.data;
                    const average = data.station_cnt > 0
                        ? data.device_total / data.station_cnt
                        : null;
                    return `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(data.district)}</div>`
                        + `站点数：${formatCount(data.station_cnt)} 个<br>`
                        + `设备数：${formatCount(data.device_total)} 台<br>`
                        + `地址数：${formatCount(data.location_cnt)} 个<br>`
                        + `单站平均设备：${formatDecimal(average)} 台/站`;
                },
            },
            xAxis: {
                type: "value",
                minInterval: 1,
                axisLabel: {
                    color: "#64748b",
                    fontSize: 11,
                    formatter: (value) => formatCount(value),
                },
                splitLine: { lineStyle: { color: "#edf2f7" } },
                axisLine: { show: false },
                axisTick: { show: false },
            },
            yAxis: {
                type: "category",
                inverse: true,
                data: list.map((item) => item.district),
                axisTick: { show: false },
                axisLine: { show: false },
                axisLabel: {
                    color: "#334e68",
                    fontSize: 12,
                    width: 58,
                    overflow: "truncate",
                },
            },
            series: [{
                name: meta.label,
                type: "bar",
                barMaxWidth: 20,
                data,
                itemStyle: { borderRadius: [0, 4, 4, 0] },
                label: {
                    show: true,
                    position: "right",
                    color: "#334e68",
                    fontSize: 11,
                    fontWeight: 600,
                    formatter: (params) => formatCount(params.value),
                },
                emphasis: { itemStyle: { color: "#1d4ed8" } },
            }],
        };
    }

    function renderDistrictChart() {
        const chart = state.charts.district;
        if (!chart) return;
        const rows = districtChartRows();
        if (!rows.length) {
            setEmptyChartGraphic(chart, "当前筛选下暂无行政区数据");
            return;
        }
        chart.setOption(buildDistrictOption(rows), true);
    }

    function typeChartRows() {
        return state.rows.filter((row) => {
            if (state.district && row.district !== state.district) return false;
            return true;
        });
    }

    function buildTypeOption(rows) {
        const metric = state.typeMetric;
        const meta = METRICS[metric];
        const byType = new Map();
        rows.forEach((row) => {
            const code = String(row.facility_type);
            if (!byType.has(code)) {
                byType.set(code, {
                    facilityType: code,
                    facilityName: row.facility_name || facilityMeta(code).name,
                    station_cnt: 0,
                    device_total: 0,
                    location_cnt: 0,
                });
            }
            const entry = byType.get(code);
            entry.station_cnt += toNumber(row.station_cnt);
            entry.device_total += toNumber(row.device_total);
            entry.location_cnt += toNumber(row.location_cnt);
        });
        const list = Array.from(byType.values()).sort((left, right) => {
            return Number(left.facilityType) - Number(right.facilityType);
        });
        const total = list.reduce((sum, item) => sum + item[metric], 0);
        const selectedExists = list.some((item) => String(item.facilityType) === String(state.facilityType));
        const data = list.map((item) => {
            const typeMeta = facilityMeta(item.facilityType);
            const dimmed = state.facilityType && selectedExists
                && String(item.facilityType) !== String(state.facilityType);
            const value = item[metric];
            return {
                name: item.facilityName,
                value,
                facilityType: item.facilityType,
                station_cnt: item.station_cnt,
                device_total: item.device_total,
                location_cnt: item.location_cnt,
                percent: total > 0 ? (value / total) * 100 : 0,
                itemStyle: { color: typeMeta.color, opacity: dimmed ? 0.3 : 1 },
            };
        });
        return {
            animationDuration: 420,
            title: {
                text: formatCount(total),
                subtext: `${meta.label}合计`,
                left: "32%",
                top: "41%",
                textAlign: "center",
                textStyle: { color: "#10233f", fontSize: 22, fontWeight: 700 },
                subtextStyle: { color: "#52657c", fontSize: 12 },
                itemGap: 4,
            },
            tooltip: {
                trigger: "item",
                confine: true,
                formatter: (params) => {
                    const item = params.data;
                    return `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(item.name)}</div>`
                        + `${meta.label}：${formatCount(item.value)} ${meta.unit}<br>`
                        + `占当前范围：${formatPercent(item.percent)}<br>`
                        + `站点数：${formatCount(item.station_cnt)} 个<br>`
                        + `设备数：${formatCount(item.device_total)} 台`;
                },
            },
            legend: {
                orient: "vertical",
                right: 6,
                top: "middle",
                itemWidth: 10,
                itemHeight: 10,
                itemGap: 14,
                icon: "circle",
                selectedMode: false,
                textStyle: { color: "#334e68", fontSize: 12 },
                formatter: (name) => {
                    const item = data.find((entry) => entry.name === name);
                    return item ? `${name}  ${formatPercent(item.percent)}` : name;
                },
            },
            series: [{
                name: meta.label,
                type: "pie",
                radius: ["47%", "69%"],
                center: ["32%", "50%"],
                avoidLabelOverlap: true,
                minAngle: 3,
                itemStyle: {
                    borderColor: "#ffffff",
                    borderWidth: 2,
                    borderRadius: 4,
                },
                label: { show: false },
                labelLine: { show: false },
                emphasis: { scale: true, scaleSize: 4 },
                data,
            }],
        };
    }

    function renderTypeChart() {
        const chart = state.charts.type;
        if (!chart) return;
        const rows = typeChartRows();
        if (!rows.length) {
            setEmptyChartGraphic(chart, "当前筛选下暂无设施类型数据");
            return;
        }
        chart.setOption(buildTypeOption(rows), true);
    }

    function buildMatrixOption(rows) {
        const metric = state.matrixMetric;
        const isShare = metric === "device_share";
        const byDistrict = new Map();
        const byCell = new Map();
        rows.forEach((row) => {
            const district = row.district || "未知";
            const code = String(row.facility_type);
            if (!byDistrict.has(district)) {
                byDistrict.set(district, { district, station_cnt: 0, device_total: 0 });
            }
            const districtEntry = byDistrict.get(district);
            districtEntry.station_cnt += toNumber(row.station_cnt);
            districtEntry.device_total += toNumber(row.device_total);

            const cellKey = `${district}::${code}`;
            if (!byCell.has(cellKey)) {
                byCell.set(cellKey, { district, facilityType: code, station_cnt: 0, device_total: 0 });
            }
            const cell = byCell.get(cellKey);
            cell.station_cnt += toNumber(row.station_cnt);
            cell.device_total += toNumber(row.device_total);
        });
        const sortKey = isShare ? "device_total" : metric;
        const districtEntries = Array.from(byDistrict.values()).sort((left, right) => {
            return right[sortKey] - left[sortKey]
                || left.district.localeCompare(right.district, "zh-CN");
        });
        const districts = districtEntries.map((item) => item.district);
        const typeCodes = FACILITY_ORDER.map((code) => String(code))
            .filter((code) => Array.from(byCell.values()).some((cell) => cell.facilityType === code));
        Array.from(byCell.values()).forEach((cell) => {
            if (!typeCodes.includes(cell.facilityType)) typeCodes.push(cell.facilityType);
        });

        const series = typeCodes.map((code) => {
            const typeMeta = facilityMeta(code);
            const data = districts.map((district) => {
                const districtEntry = byDistrict.get(district);
                const cell = byCell.get(`${district}::${code}`) || {
                    district,
                    facilityType: code,
                    station_cnt: 0,
                    device_total: 0,
                };
                const share = districtEntry.device_total > 0
                    ? (cell.device_total / districtEntry.device_total) * 100
                    : 0;
                const rawValue = metric === "station_cnt"
                    ? cell.station_cnt
                    : metric === "device_total"
                        ? cell.device_total
                        : share;
                const rowDim = state.district && state.district !== district;
                const typeDim = state.facilityType && String(state.facilityType) !== String(code);
                return {
                    value: Number(rawValue.toFixed(4)),
                    district,
                    facilityType: code,
                    station_cnt: cell.station_cnt,
                    device_total: cell.device_total,
                    device_share: share,
                    district_station_cnt: districtEntry.station_cnt,
                    district_device_total: districtEntry.device_total,
                    itemStyle: { opacity: rowDim || typeDim ? 0.28 : 1 },
                };
            });
            return {
                name: typeMeta.name,
                type: "bar",
                stack: "resource-structure",
                barMaxWidth: 20,
                itemStyle: { color: typeMeta.color },
                emphasis: { focus: "series" },
                label: isShare
                    ? {
                        show: true,
                        color: "#ffffff",
                        fontSize: 10,
                        fontWeight: 600,
                        formatter: (params) => {
                            const value = Number(params.value);
                            return value >= 8 ? `${value.toFixed(0)}%` : "";
                        },
                    }
                    : { show: false },
                data,
            };
        });

        return {
            animationDuration: 420,
            grid: { left: 78, right: 26, top: 46, bottom: 24 },
            legend: {
                top: 0,
                left: 0,
                itemWidth: 10,
                itemHeight: 10,
                itemGap: 16,
                icon: "circle",
                selectedMode: false,
                textStyle: { color: "#334e68", fontSize: 12 },
            },
            tooltip: {
                trigger: "item",
                confine: true,
                formatter: (params) => {
                    const item = params.data;
                    const typeName = facilityMeta(item.facilityType).name;
                    return `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(item.district)} · ${escapeHtml(typeName)}</div>`
                        + `站点数：${formatCount(item.station_cnt)} 个<br>`
                        + `设备数：${formatCount(item.device_total)} 台<br>`
                        + `占该区设备：${formatPercent(item.device_share)}`;
                },
            },
            xAxis: {
                type: "value",
                min: 0,
                max: isShare ? 100 : null,
                minInterval: isShare ? undefined : 1,
                axisLabel: {
                    color: "#64748b",
                    fontSize: 11,
                    formatter: (value) => isShare ? `${value}%` : formatCount(value),
                },
                splitLine: { lineStyle: { color: "#edf2f7" } },
                axisLine: { show: false },
                axisTick: { show: false },
            },
            yAxis: {
                type: "category",
                inverse: true,
                data: districts,
                axisTick: { show: false },
                axisLine: { show: false },
                axisLabel: { color: "#334e68", fontSize: 12 },
            },
            series,
        };
    }

    function renderMatrixChart() {
        const chart = state.charts.matrix;
        if (!chart) return;
        const rows = state.rows;
        if (!rows.length) {
            setEmptyChartGraphic(chart, "暂无区域与设施矩阵数据");
            return;
        }
        chart.setOption(buildMatrixOption(rows), true);
    }

    function renderStructureView() {
        renderScopeSummary();
        renderKpis();
        syncFilterControls();
        renderDistrictChart();
        renderTypeChart();
        renderMatrixChart();
    }

    function applyFilterChange() {
        renderStructureView();
    }

    function setActiveSubnav(targetId) {
        document.querySelectorAll("#resource-subnav .subnav-link").forEach((link) => {
            const active = link.dataset.resourceTarget === targetId;
            link.classList.toggle("is-active", active);
            if (active) link.setAttribute("aria-current", "location");
            else link.removeAttribute("aria-current");
        });
    }

    function scrollToStructureTarget(targetId) {
        const behavior = prefersReducedMotion.matches ? "auto" : "smooth";
        if (targetId === "resource-overview") {
            window.scrollTo({ top: 0, behavior });
            return;
        }
        const target = $(targetId);
        if (!target) return;
        const header = document.querySelector(".topbar-shell");
        const offset = (header ? header.getBoundingClientRect().bottom : 110) + 20;
        const top = target.getBoundingClientRect().top + window.scrollY - offset;
        window.scrollTo({ top: Math.max(0, top), behavior });
    }

    function switchToStructure(targetId, options = {}) {
        const target = STRUCTURE_TARGETS.includes(targetId) ? targetId : "resource-overview";
        setActiveSubnav(target);
        if (options.updateHistory !== false) {
            window.history.replaceState(null, "", `#${target}`);
        }
        if (options.scroll !== false) scrollToStructureTarget(target);
    }

    function updateActiveSubnavOnScroll() {
        state.scrollTicking = false;
        const header = document.querySelector(".topbar-shell");
        const offset = (header ? header.getBoundingClientRect().bottom : 110) + 24;
        let activeTarget = STRUCTURE_TARGETS[0];
        STRUCTURE_TARGETS.forEach((targetId) => {
            const target = $(targetId);
            if (target && target.getBoundingClientRect().top <= offset) activeTarget = targetId;
        });
        setActiveSubnav(activeTarget);
    }

    function bindMetricButtons(containerId, dataKey, callback) {
        const container = $(containerId);
        if (!container) return;
        container.querySelectorAll("button").forEach((button) => {
            button.addEventListener("click", () => {
                const value = button.dataset[dataKey];
                if (!value || button.classList.contains("active")) return;
                callback(value, container, dataKey);
            });
        });
    }

    function bindEvents() {
        const districtSelect = $("resource-district-filter");
        if (districtSelect) {
            districtSelect.addEventListener("change", () => {
                state.district = districtSelect.value;
                applyFilterChange();
            });
        }
        const facilityContainer = $("resource-facility-filter");
        if (facilityContainer) {
            facilityContainer.querySelectorAll(".resource-seg-btn").forEach((button) => {
                button.addEventListener("click", () => {
                    if (button.disabled) return;
                    const value = button.dataset.facilityFilter || "";
                    if (String(state.facilityType) === String(value)) return;
                    state.facilityType = value;
                    applyFilterChange();
                });
            });
        }
        const resetButton = $("resource-reset-btn");
        if (resetButton) {
            resetButton.addEventListener("click", () => {
                if (!state.loaded || (!state.district && !state.facilityType)) return;
                state.district = "";
                state.facilityType = "";
                applyFilterChange();
            });
        }

        bindMetricButtons("resource-district-metric", "districtMetric", (value, container, dataKey) => {
            state.districtMetric = value;
            setPressed(container, dataKey, value);
            renderDistrictChart();
        });
        bindMetricButtons("resource-type-metric", "typeMetric", (value, container, dataKey) => {
            state.typeMetric = value;
            setPressed(container, dataKey, value);
            renderTypeChart();
        });
        bindMetricButtons("resource-matrix-metric", "matrixMetric", (value, container, dataKey) => {
            state.matrixMetric = value;
            setPressed(container, dataKey, value);
            renderMatrixChart();
        });
        document.querySelectorAll("#resource-subnav .subnav-link").forEach((link) => {
            link.addEventListener("click", (event) => {
                event.preventDefault();
                switchToStructure(link.dataset.resourceTarget || "resource-overview");
            });
        });

        window.addEventListener("scroll", () => {
            if (state.scrollTicking) return;
            state.scrollTicking = true;
            window.requestAnimationFrame(updateActiveSubnavOnScroll);
        }, { passive: true });

        window.addEventListener("resize", () => {
            if (state.chartResizeFrame) {
                window.cancelAnimationFrame(state.chartResizeFrame);
            }
            state.chartResizeFrame = window.requestAnimationFrame(() => {
                state.chartResizeFrame = null;
                resizeCharts();
                positionFacilityIndicator();
            });
        });

        window.addEventListener("load", positionFacilityIndicator);
        if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(positionFacilityIndicator);
        }
    }

    function applyInitialView() {
        const hash = window.location.hash;
        const target = STRUCTURE_TARGETS.includes(hash.slice(1)) ? hash.slice(1) : "resource-overview";
        switchToStructure(target, { updateHistory: false, scroll: false });
        if (target !== "resource-overview") {
            window.requestAnimationFrame(() => scrollToStructureTarget(target));
        }
    }

    async function loadOverview() {
        try {
            const response = await fetch(OVERVIEW_API, { headers: { Accept: "application/json" } });
            if (!response.ok) {
                throw new Error(`站点资源接口请求失败（HTTP ${response.status}）`);
            }
            const payload = await response.json();
            state.rows = Array.isArray(payload.rows) ? payload.rows : [];
            state.loaded = true;
            renderHeading();
            populateDistrictFilter();
            setFilterControlsEnabled(true);
            syncFilterControls();
            initCharts();
            renderStructureView();
        } catch (error) {
            console.error("站点资源概览加载失败：", error);
            showLoadError(`站点资源数据加载失败：${error && error.message ? error.message : "请检查 Flask 接口与数据库连接。"}`);
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        setFilterControlsEnabled(false);
        syncFilterControls();
        bindEvents();
        applyInitialView();
        loadOverview();
    });
})();
