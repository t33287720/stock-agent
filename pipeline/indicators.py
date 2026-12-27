"""從歷史股價算出每支股票「最新一天」的技術指標。

輸入：全市場歷史股價（每列 = 某支股票某一天）
輸出：每支股票一列，欄位就是 App 可以拿來篩選、排序的數值。
"""
import numpy as np
import pandas as pd

SPARK_DAYS = 60  # 個股迷你走勢圖收盤價天數（也是 App 規則回測可用的天數）


def _kd(high: pd.Series, low: pd.Series, close: pd.Series) -> tuple[np.ndarray, np.ndarray]:
    """台股慣用 KD：9 日 RSV，K = 2/3 前K + 1/3 RSV，D = 2/3 前D + 1/3 K，起始值 50。"""
    low9 = low.rolling(9, min_periods=1).min()
    high9 = high.rolling(9, min_periods=1).max()
    rsv = ((close - low9) / (high9 - low9 + 1e-9) * 100).clip(0, 100).to_numpy()
    k, d = np.empty(len(rsv)), np.empty(len(rsv))
    prev_k = prev_d = 50.0
    for i, r in enumerate(rsv):
        prev_k = prev_k * 2 / 3 + r / 3
        prev_d = prev_d * 2 / 3 + prev_k / 3
        k[i], d[i] = prev_k, prev_d
    return k, d


def _rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / period, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / period, adjust=False).mean()
    return 100 - 100 / (1 + gain / loss.replace(0, np.nan))


RANGE_DAYS = 100


def range_position(close: pd.Series, high: pd.Series, low: pd.Series, days: int = RANGE_DAYS) -> dict | None:
    """近 days 日（不足則用全部）高低區間：high／low／pos（現價在區間的 0~100%）／from_high（距高點 %）／days（實際天數）。"""
    if len(close) < 2:
        return None
    hi, lo, last = float(high.iloc[-days:].max()), float(low.iloc[-days:].min()), float(close.iloc[-1])
    pos = (last - lo) / (hi - lo) * 100 if hi > lo else 50.0
    return {"high": round(hi, 2), "low": round(lo, 2), "pos": round(pos, 1),
            "from_high": round((last / hi - 1) * 100, 1), "days": int(min(len(close), days))}


def _up_streak(close: pd.Series, cap: int = 20) -> int | None:
    """從最新日往回數連續 close > 前日 close 的天數（上限 cap）；資料不足 cap+1 天回傳 None。"""
    if len(close) < cap + 1:
        return None
    diffs = close.diff().iloc[-cap:].to_numpy()
    streak = 0
    for d in diffs[::-1]:
        if d > 0:
            streak += 1
        else:
            break
    return streak


def _one_stock(s: pd.DataFrame) -> dict:
    close, high, low, vol = s["close"], s["high"], s["low"], s["volume"]
    n = len(s)

    def ma(window):
        return close.iloc[-window:].mean() if n >= window else None

    def ret(days):
        return (close.iloc[-1] / close.iloc[-1 - days] - 1) * 100 if n > days else None

    k, d = _kd(high, low, close)
    dif = close.ewm(span=12, adjust=False).mean() - close.ewm(span=26, adjust=False).mean()
    dea = dif.ewm(span=9, adjust=False).mean()
    rsi = _rsi(close)
    last = close.iloc[-1]
    ma5, ma20, ma60 = ma(5), ma(20), ma(60)
    prev_vol5 = vol.iloc[-6:-1].mean() if n >= 6 else None

    return {
        "change_pct":   ret(1),
        "ret_5d":       ret(5),
        "ret_20d":      ret(20),
        "lots":         vol.iloc[-1] / 1000,
        "avg_lots_20":  vol.iloc[-20:].mean() / 1000 if n >= 20 else None,
        "vol_ratio":    vol.iloc[-1] / prev_vol5 if prev_vol5 else None,
        "ma5":          ma5,
        "ma20":         ma20,
        "ma60":         ma60,
        "above_ma20":   bool(last > ma20) if ma20 else None,
        "above_ma60":   bool(last > ma60) if ma60 else None,
        "rsi":          rsi.iloc[-1] if n >= 15 else None,
        "k":            k[-1] if n >= 9 else None,
        "d":            d[-1] if n >= 9 else None,
        "kd_cross":     bool(k[-1] > d[-1] and k[-2] <= d[-2]) if n >= 10 else None,
        "macd_hist":    (dif - dea).iloc[-1] if n >= 35 else None,
        "macd_cross":   bool(dif.iloc[-1] > dea.iloc[-1] and dif.iloc[-2] <= dea.iloc[-2]) if n >= 35 else None,
        "from_high_60": (last / high.iloc[-60:].max() - 1) * 100 if n >= 60 else None,
        "up_streak":    _up_streak(close),
        # 今日收盤 >= 前 20 日最高價（未做除權息還原）
        "new_high_20":  bool(last >= high.iloc[-21:-1].max()) if n >= 21 else None,
        "spark":        [round(float(v), 2) for v in close.iloc[-SPARK_DAYS:]],
        # 與 spark 同長度、同日期的成交量（張，取整數），給 App 回測成交量條件用
        "range":        range_position(close, high, low),
        "vols":         [int(round(v / 1000)) for v in vol.iloc[-SPARK_DAYS:]],
    }


def market_summary(history: pd.DataFrame) -> dict | None:
    """最新交易日的大盤概況：漲跌平家數、漲停／跌停家數（±9.5% 近似）、成交金額與近 5 日均額倍數。
    只有一個交易日（沒有前一日可比）時回傳 None。"""
    days = sorted(history["date"].unique())
    if len(days) < 2:
        return None
    h = history.sort_values(["code", "date"]).copy()
    h["prev_close"] = h.groupby("code")["close"].shift(1)
    h["amount"] = h["close"] * h["volume"]
    today = h[h["date"] == days[-1]]
    chg = (today["close"] / today["prev_close"] - 1) * 100
    chg = chg[today["prev_close"].notna()]   # 新上市沒有前一日，不列入漲跌
    amounts = h.groupby("date")["amount"].sum()
    prev5 = amounts.reindex(days[-6:-1]).mean()
    return {
        "up": int((chg > 0).sum()),
        "down": int((chg < 0).sum()),
        "flat": int((chg == 0).sum()),
        "limit_up": int((chg >= 9.5).sum()),
        "limit_down": int((chg <= -9.5).sum()),
        "amount": round(float(amounts[days[-1]])),
        "amount_ratio": round(float(amounts[days[-1]] / prev5), 2) if prev5 else None,
    }


def industry_summary(snapshot: pd.DataFrame, min_count: int = 3) -> list[dict]:
    """依產業彙整家數與今日平均漲跌幅（%），由強到弱；家數少於 min_count 的產業不列入（避免單一股票代表整個族群）。"""
    if "industry" not in snapshot or "change_pct" not in snapshot:
        return []
    df = snapshot.dropna(subset=["industry", "change_pct"])
    g = df.groupby("industry")["change_pct"].agg(["count", "mean"])
    g = g[g["count"] >= min_count].sort_values("mean", ascending=False)
    return [{"name": n, "count": int(r["count"]), "avg": round(float(r["mean"]), 2)} for n, r in g.iterrows()]


def latest_indicators(history: pd.DataFrame) -> pd.DataFrame:
    """回傳每支「最新交易日有成交」的股票一列：代號、名稱、市場、收盤價 + 各項指標。"""
    latest_day = history["date"].max()
    history = history.sort_values(["code", "date"])
    rows = []
    for code, s in history.groupby("code", sort=False):
        if s["date"].iloc[-1] != latest_day:
            continue  # 今天沒成交（停牌等）就不列入
        last = s.iloc[-1]
        rows.append({"code": code, "name": last["name"], "market": last["market"],
                     "close": last["close"], **_one_stock(s)})
    return pd.DataFrame(rows)
