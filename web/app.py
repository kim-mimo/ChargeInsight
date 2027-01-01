"""充电桩运营分析 Flask 入口：读取 MySQL ADS 表并返回页面和 JSON 接口。"""

import json
import os
from decimal import Decimal
from pathlib import Path

from flask import Flask, jsonify, redirect, render_template, request, url_for

from db import fetch_all, fetch_one


app = Flask(__name__)
app.json.ensure_ascii = False

AMAP_JS_KEY = os.getenv("AMAP_JS_KEY", "")
AMAP_JS_SECURITY_CODE = os.getenv("AMAP_JS_SECURITY_CODE", "")
STATION_COORDS_PATH = (
    Path(__file__).resolve().parent / "static" / "data" / "station_coords.json"
)

TOP10_METRICS = {
    "kwh": ("total_kwh", "kwh_rank"),
    "fee": ("total_fee", "fee_rank"),
    "order": ("order_cnt", "order_rank"),
}

RANKING_SORTS = {
    "kwh": "kwh_rank",
    "fee": "fee_rank",
    "order": "order_rank",
}

FACILITY_NAMES = {
    1: "交流电",
    2: "直流电",
    3: "交直流一体",
    4: "其他类",
}


def facility_name(value):
    """把设施类型编码转换为页面统一使用的名称。"""
    try:
        code = int(value)
    except (TypeError, ValueError):
        return "未知"
    return FACILITY_NAMES.get(code, f"类型{code}")


def json_value(value):
    """把 MySQL 的 Decimal 转成 JSON 数字。"""
    if isinstance(value, Decimal):
        return float(value)
    return value


def json_rows(rows):
    return [
        {key: json_value(value) for key, value in row.items()}
        for row in rows
    ]


def load_coordinate_payload():
    """读取本地高德坐标映射；文件缺失时返回空数据，不影响其他接口。"""
    try:
        with STATION_COORDS_PATH.open("r", encoding="utf-8") as file:
            payload = json.load(file)
        addresses = payload.get("addresses", {})
        if not isinstance(addresses, dict):
            raise ValueError("addresses 字段格式不正确")
        return payload, addresses
    except (OSError, ValueError, json.JSONDecodeError) as error:
        app.logger.warning("站点坐标文件不可用：%s", error)
        return {"coordinate_system": "GCJ-02", "addresses": {}}, {}


COORDINATE_PAYLOAD, STATION_COORDS = load_coordinate_payload()


@app.get("/")
def index():
    return redirect(url_for("station_operation"))


@app.get("/station-operation")
def station_operation():
    return render_template(
        "station_operation.html",
        active_module="station_operation",
        amap_js_key=AMAP_JS_KEY,
        amap_js_security_code=AMAP_JS_SECURITY_CODE,
    )


@app.get("/user-behavior")
def user_behavior():
    return render_template("user_behavior.html", active_module="user_behavior")


@app.get("/facility-benefit")
def facility_benefit():
    return render_template("facility_benefit.html", active_module="facility_benefit")


@app.get("/time-pattern")
def time_pattern():
    return render_template("time_pattern.html", active_module="time_pattern")


@app.get("/battery-monitor")
def battery_monitor():
    return render_template("battery_monitor.html", active_module="battery_monitor")


@app.get("/station-resource")
def station_resource():
    return render_template(
        "station_resource.html",
        active_module="station_resource",
        amap_js_key=AMAP_JS_KEY,
        amap_js_security_code=AMAP_JS_SECURITY_CODE,
    )


@app.get("/api/station-operation/kpi")
def station_operation_kpi():
    row = fetch_one(
        """
        SELECT
            COUNT(*) AS station_cnt,
            COALESCE(SUM(order_cnt), 0) AS order_cnt,
            ROUND(COALESCE(SUM(total_kwh), 0), 2) AS total_kwh,
            ROUND(COALESCE(SUM(total_fee), 0), 2) AS total_fee,
            ROUND(
                COALESCE(SUM(total_kwh), 0) / NULLIF(SUM(order_cnt), 0), 2
            ) AS avg_kwh,
            COALESCE(SUM(weekday_order_cnt), 0) AS weekday_order_cnt,
            COALESCE(SUM(weekend_order_cnt), 0) AS weekend_order_cnt
        FROM ads_station_operation
        """
    )
    return jsonify({key: json_value(value) for key, value in row.items()})


@app.get("/api/station-operation/top10")
def station_operation_top10():
    metric = request.args.get("metric", "kwh").strip().lower()
    if metric not in TOP10_METRICS:
        return jsonify({"error": "metric 仅支持 kwh、fee、order"}), 400

    metric_column, rank_column = TOP10_METRICS[metric]
    rows = fetch_all(
        f"""
        SELECT
            station_id,
            station_name,
            district,
            order_cnt,
            total_kwh,
            total_fee,
            {metric_column} AS metric_value,
            {rank_column} AS metric_rank
        FROM ads_station_operation
        ORDER BY {metric_column} DESC, station_id ASC
        LIMIT 10
        """
    )
    return jsonify(json_rows(rows))


@app.get("/api/station-operation/district")
def station_operation_district():
    rows = fetch_all(
        """
        SELECT
            district,
            COUNT(*) AS station_cnt,
            SUM(order_cnt) AS order_cnt,
            ROUND(SUM(total_kwh), 2) AS total_kwh,
            ROUND(SUM(total_fee), 2) AS total_fee,
            ROUND(SUM(total_kwh) / NULLIF(SUM(order_cnt), 0), 2) AS avg_kwh
        FROM ads_station_operation
        GROUP BY district
        ORDER BY total_kwh DESC, district ASC
        """
    )
    return jsonify(json_rows(rows))


@app.get("/api/station-operation/map")
def station_operation_map():
    rows = fetch_all(
        """
        SELECT
            station_id,
            station_name,
            district,
            address,
            facility_type,
            device_count,
            order_cnt,
            total_kwh,
            total_fee,
            avg_kwh,
            kwh_rank,
            fee_rank,
            order_rank
        FROM ads_station_operation
        ORDER BY station_id ASC
        """
    )

    grouped = {}
    missing_addresses = set()
    for row in json_rows(rows):
        address = (row.get("address") or "").strip()
        if not address:
            continue

        coordinate = STATION_COORDS.get(address)
        if not coordinate:
            missing_addresses.add(address)
            continue

        point = grouped.get(address)
        if point is None:
            point = {
                "address": address,
                "district": row.get("district") or "未知",
                "lng": coordinate["lng"],
                "lat": coordinate["lat"],
                "level": coordinate.get("level", ""),
                "is_approximate": coordinate.get("is_approximate", True),
                "station_cnt": 0,
                "device_count": 0,
                "order_cnt": 0,
                "total_kwh": 0.0,
                "total_fee": 0.0,
                "stations": [],
            }
            grouped[address] = point

        point["station_cnt"] += 1
        point["device_count"] += int(row.get("device_count") or 0)
        point["order_cnt"] += int(row.get("order_cnt") or 0)
        point["total_kwh"] += float(row.get("total_kwh") or 0)
        point["total_fee"] += float(row.get("total_fee") or 0)
        point["stations"].append(
            {
                "station_id": row.get("station_id"),
                "station_name": row.get("station_name"),
                "facility_type": row.get("facility_type"),
                "order_cnt": row.get("order_cnt"),
                "total_kwh": row.get("total_kwh"),
                "total_fee": row.get("total_fee"),
                "avg_kwh": row.get("avg_kwh"),
                "kwh_rank": row.get("kwh_rank"),
                "fee_rank": row.get("fee_rank"),
                "order_rank": row.get("order_rank"),
            }
        )

    points = []
    for point in grouped.values():
        point["total_kwh"] = round(point["total_kwh"], 2)
        point["total_fee"] = round(point["total_fee"], 2)
        point["stations"].sort(key=lambda item: item.get("kwh_rank") or 999999)
        points.append(point)
    points.sort(key=lambda item: (-item["total_kwh"], item["address"]))

    return jsonify(
        {
            "coordinate_system": COORDINATE_PAYLOAD.get(
                "coordinate_system", "GCJ-02"
            ),
            "source": COORDINATE_PAYLOAD.get("source", "amap_geocode"),
            "generated_at": COORDINATE_PAYLOAD.get("generated_at", ""),
            "point_count": len(points),
            "missing_addresses": sorted(missing_addresses),
            "points": points,
        }
    )


@app.get("/api/station-operation/ranking")
def station_operation_ranking():
    sort = request.args.get("sort", "kwh").strip().lower()
    if sort not in RANKING_SORTS:
        return jsonify({"error": "sort 仅支持 kwh、fee、order"}), 400

    order_column = RANKING_SORTS[sort]
    rows = fetch_all(
        f"""
        SELECT
            station_id,
            station_name,
            district,
            device_count,
            order_cnt,
            total_kwh,
            total_fee,
            avg_kwh,
            kwh_rank,
            fee_rank,
            order_rank
        FROM ads_station_operation
        ORDER BY {order_column} ASC, station_id ASC
        """
    )
    return jsonify(json_rows(rows))


@app.get("/api/user-behavior/users")
def user_behavior_users():
    rows = fetch_all(
        """
        SELECT
            user_id,
            platform,
            order_cnt,
            total_kwh,
            total_fee,
            avg_fee,
            avg_kwh,
            active_days
        FROM ads_user_behavior
        ORDER BY platform ASC, user_id ASC
        """
    )
    return jsonify({"rows": json_rows(rows), "row_count": len(rows)})


@app.get("/api/facility-benefit/overview")
def facility_benefit_overview():
    rows = fetch_all(
        """
        SELECT
            facility_type,
            facility_name,
            order_cnt,
            total_kwh,
            total_fee,
            avg_unit_price,
            avg_hours,
            avg_kwh,
            avg_fee,
            kwh_share,
            fee_share,
            order_share,
            kwh_rank,
            fee_rank,
            etl_time
        FROM ads_facility_benefit
        ORDER BY total_kwh DESC, facility_type ASC
        """
    )

    total_order = sum(int(row.get("order_cnt") or 0) for row in rows)
    total_kwh = sum(
        (Decimal(row.get("total_kwh") or 0) for row in rows),
        Decimal("0"),
    )
    total_fee = sum(
        (Decimal(row.get("total_fee") or 0) for row in rows),
        Decimal("0"),
    )
    weighted_hours = sum(
        (
            Decimal(row.get("avg_hours") or 0) * int(row.get("order_cnt") or 0)
            for row in rows
        ),
        Decimal("0"),
    )

    avg_unit_price = total_fee / total_kwh if total_kwh else Decimal("0")
    avg_kwh = total_kwh / total_order if total_order else Decimal("0")
    avg_fee = total_fee / total_order if total_order else Decimal("0")
    avg_hours = weighted_hours / total_order if total_order else Decimal("0")

    updated_values = [row["etl_time"] for row in rows if row.get("etl_time")]
    updated_at = (
        max(updated_values).strftime("%Y-%m-%d %H:%M:%S")
        if updated_values
        else ""
    )

    payload_rows = json_rows(rows)
    for row in payload_rows:
        row.pop("etl_time", None)

    return jsonify(
        {
            "rows": payload_rows,
            "row_count": len(payload_rows),
            "totals": {
                "facility_type_cnt": len(payload_rows),
                "order_cnt": total_order,
                "total_kwh": float(round(total_kwh, 2)),
                "total_fee": float(round(total_fee, 2)),
                "avg_unit_price": float(round(avg_unit_price, 2)),
                "avg_kwh": float(round(avg_kwh, 2)),
                "avg_fee": float(round(avg_fee, 2)),
                "avg_hours": float(round(avg_hours, 2)),
            },
            "updated_at": updated_at,
            "source": "charger_ads.ads_facility_benefit",
        }
    )


@app.get("/api/time-pattern/overview")
def time_pattern_overview():
    rows = fetch_all(
        """
        SELECT
            stat_date,
            week_flag,
            start_hour,
            hour_slot,
            time_period,
            order_cnt,
            total_kwh,
            total_fee,
            avg_hours,
            kwh_per_order,
            fee_per_order
        FROM ads_time_pattern
        ORDER BY stat_date ASC, start_hour ASC, week_flag ASC
        """
    )

    payload_rows = []
    for row in json_rows(rows):
        item = dict(row)
        stat_date = item.get("stat_date")
        if hasattr(stat_date, "isoformat"):
            item["stat_date"] = stat_date.isoformat()
        payload_rows.append(item)

    return jsonify(
        {
            "rows": payload_rows,
            "row_count": len(payload_rows),
            "source": "charger_ads.ads_time_pattern",
        }
    )


@app.get("/api/battery-monitor/overview")
def battery_monitor_overview():
    rows = fetch_all(
        """
        SELECT
            session_id,
            stat_date,
            stat_hour,
            hour_record_cnt,
            hour_avg_soc,
            hour_max_voltage_diff,
            hour_max_temp_diff,
            hour_avg_current,
            session_record_cnt,
            session_soc_avg,
            session_soc_min,
            session_soc_max,
            session_max_voltage_diff,
            session_max_temp_diff,
            session_temp_max,
            session_temp_min,
            first_time,
            last_time,
            duration_min,
            is_session_abnormal,
            session_abnormal_reason,
            is_hour_abnormal,
            hour_abnormal_reason
        FROM ads_battery_monitor
        ORDER BY stat_date ASC, stat_hour ASC, session_id ASC
        """
    )

    payload_rows = json_rows(rows)
    return jsonify(
        {
            "rows": payload_rows,
            "row_count": len(payload_rows),
            "source": "charger_ads.ads_battery_monitor",
        }
    )


@app.get("/api/station-resource/overview")
def station_resource_overview():
    rows = fetch_all(
        """
        SELECT
            district,
            facility_type,
            station_cnt,
            device_total,
            max_device,
            location_cnt
        FROM ads_station_resource
        ORDER BY district ASC, facility_type ASC
        """
    )

    payload_rows = []
    for row in json_rows(rows):
        item = dict(row)
        try:
            item["facility_type"] = int(item.get("facility_type"))
        except (TypeError, ValueError):
            pass
        item["facility_name"] = facility_name(item.get("facility_type"))
        payload_rows.append(item)

    total_stations = sum(int(row.get("station_cnt") or 0) for row in payload_rows)
    total_devices = sum(int(row.get("device_total") or 0) for row in payload_rows)
    total_locations = sum(int(row.get("location_cnt") or 0) for row in payload_rows)
    district_count = len({row.get("district") for row in payload_rows if row.get("district")})
    avg_devices = (
        round(total_devices / total_stations, 2) if total_stations else 0.0
    )

    return jsonify(
        {
            "rows": payload_rows,
            "row_count": len(payload_rows),
            "totals": {
                "station_cnt": total_stations,
                "device_total": total_devices,
                "location_cnt": total_locations,
                "district_cnt": district_count,
                "avg_device_per_station": avg_devices,
            },
            "source": "charger_ads.ads_station_resource",
        }
    )


@app.get("/api/station-resource/map")
def station_resource_map():
    rows = fetch_all(
        """
        SELECT
            station_id,
            station_name,
            district,
            address,
            facility_type,
            device_count
        FROM ads_station_operation
        ORDER BY station_id ASC
        """
    )

    grouped = {}
    missing_addresses = set()
    for row in json_rows(rows):
        address = (row.get("address") or "").strip()
        if not address:
            continue

        coordinate = STATION_COORDS.get(address)
        if not coordinate:
            missing_addresses.add(address)
            continue

        point = grouped.get(address)
        if point is None:
            point = {
                "address": address,
                "district": row.get("district") or "未知",
                "lng": coordinate["lng"],
                "lat": coordinate["lat"],
                "level": coordinate.get("level", ""),
                "is_approximate": coordinate.get("is_approximate", True),
                "station_cnt": 0,
                "device_count": 0,
                "stations": [],
            }
            grouped[address] = point

        raw_type = row.get("facility_type")
        try:
            type_code = int(raw_type)
        except (TypeError, ValueError):
            type_code = raw_type
        device_count = int(row.get("device_count") or 0)
        point["station_cnt"] += 1
        point["device_count"] += device_count
        point["stations"].append(
            {
                "station_id": row.get("station_id"),
                "station_name": row.get("station_name"),
                "facility_type": type_code,
                "facility_name": facility_name(type_code),
                "device_count": device_count,
            }
        )

    points = []
    for point in grouped.values():
        point["stations"].sort(
            key=lambda item: (
                -int(item.get("device_count") or 0),
                str(item.get("station_name") or ""),
            )
        )
        points.append(point)
    points.sort(
        key=lambda item: (
            -item["device_count"],
            -item["station_cnt"],
            item["address"],
        )
    )

    return jsonify(
        {
            "coordinate_system": COORDINATE_PAYLOAD.get(
                "coordinate_system", "GCJ-02"
            ),
            "source": COORDINATE_PAYLOAD.get("source", "amap_geocode"),
            "data_source": "charger_ads.ads_station_operation",
            "generated_at": COORDINATE_PAYLOAD.get("generated_at", ""),
            "point_count": len(points),
            "missing_addresses": sorted(missing_addresses),
            "points": points,
        }
    )


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
