"""MySQL 查询工具：供 Flask 读取 charger_ads 应用库。"""

import os
import time
from contextlib import contextmanager

import pymysql
from pymysql.cursors import DictCursor


MYSQL_CONFIG = {
    "host": os.getenv("CHARGER_MYSQL_HOST", "127.0.0.1"),
    "port": int(os.getenv("CHARGER_MYSQL_PORT", "3306")),
    "user": os.getenv("CHARGER_MYSQL_USER", "charger_user"),
    # 仅从环境变量读取数据库密码，不在仓库中保留默认凭据
    "password": os.getenv("CHARGER_MYSQL_PASSWORD", ""),
    "database": os.getenv("CHARGER_MYSQL_DATABASE", "charger_ads"),
    "charset": "utf8mb4",
    "cursorclass": DictCursor,
    "autocommit": True,
    "connect_timeout": 8,
    "read_timeout": 30,
    "write_timeout": 30,
}

# 读接口只执行 SELECT，可对连接中断、读超时和短暂锁等待做有限重试。
RETRYABLE_ERROR_CODES = {1040, 1205, 1213, 2003, 2006, 2013}
MAX_READ_ATTEMPTS = 2


@contextmanager
def get_connection():
    """获取一次 MySQL 连接，用完自动关闭。"""
    conn = pymysql.connect(**MYSQL_CONFIG)
    try:
        yield conn
    finally:
        conn.close()


def _fetch(sql, params, many):
    for attempt in range(MAX_READ_ATTEMPTS):
        try:
            with get_connection() as conn:
                with conn.cursor() as cursor:
                    cursor.execute(sql, params or ())
                    return cursor.fetchall() if many else cursor.fetchone()
        except pymysql.OperationalError as error:
            code = error.args[0] if error.args else None
            if attempt + 1 >= MAX_READ_ATTEMPTS or code not in RETRYABLE_ERROR_CODES:
                raise
            time.sleep(0.8)


def fetch_all(sql, params=None):
    """执行查询，返回全部结果，每一行是字典。"""
    return _fetch(sql, params, True)


def fetch_one(sql, params=None):
    """执行查询，返回第一行结果。"""
    return _fetch(sql, params, False)


if __name__ == "__main__":
    # 单独运行本文件，用来测试 MySQL 是否连通
    row = fetch_one(
        "SELECT COUNT(*) AS station_cnt FROM ads_station_operation"
    )
    print(row)
