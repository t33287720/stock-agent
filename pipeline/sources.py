"""從證交所（上市）與櫃買中心（上櫃）抓每日全市場資料。

每個函式一次拿到「某一天、整個市場」的資料，所以每天只需要打幾次 API。
只保留一般股票（4 位數代號、不以 0 開頭），ETF、權證等不收。
"""
import re
import time
from datetime import date

import requests

HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}


def _get_json(url: str, tries: int = 5):
    """GET 並解析 JSON；失敗會重試（櫃買中心從國外連線偶爾會傳到一半斷線）。"""
    for attempt in range(1, tries + 1):
        try:
            resp = requests.get(url, headers=HEADERS, timeout=60)
            resp.raise_for_status()
            return resp.json()
        except (requests.RequestException, ValueError) as e:
            if attempt == tries:
                raise RuntimeError(f"連線失敗（已重試 {tries} 次）：{url}\n{e}") from e
            time.sleep(5 * attempt)


def _num(value) -> float | None:
    """'1,234.5' → 1234.5；'--'、'-'、'N/A'、空字串 → None。"""
    try:
        return float(str(value).replace(",", "").strip())
    except ValueError:
        return None


def is_stock(code: str) -> bool:
    return len(code) == 4 and code.isdigit() and code[0] != "0"


def _pick(fields: list[str], row: list, *names: str) -> list:
    fields = [f.strip() for f in fields]  # 櫃買中心的欄位名稱有時帶前後空白
    return [row[fields.index(n)] for n in names]


def twse_prices(day: date) -> list[dict] | None:
    """上市股票某一天的開高低收量。休市或還沒公布時回傳 None。"""
    data = _get_json("https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX"
                     f"?date={day:%Y%m%d}&type=ALLBUT0999&response=json")
    if data.get("stat") != "OK":
        return None
    table = next((t for t in data.get("tables", []) if "證券代號" in (t.get("fields") or [])), None)
    if not table or not table.get("data"):
        return None

    rows = []
    for r in table["data"]:
        code, name, o, h, l, c, vol = _pick(table["fields"], r, "證券代號", "證券名稱",
                                            "開盤價", "最高價", "最低價", "收盤價", "成交股數")
        code = code.strip()
        if is_stock(code) and _num(c) is not None:  # 收盤價 '--' 代表當天沒成交
            rows.append({"date": day.isoformat(), "code": code, "name": name.strip(), "market": "上市",
                         "open": _num(o), "high": _num(h), "low": _num(l), "close": _num(c),
                         "volume": _num(vol)})
    return rows


def tpex_prices(day: date) -> list[dict]:
    """上櫃股票某一天的開高低收量。沒有資料時回傳空 list。

    用「不含定價」版本：成交股數只算一般交易時段，跟上市 MI_INDEX 口徑一致。
    （dailyQuotes 會把 14:30 盤後定價交易也算進去，鎖漲停的日子成交量可能多好幾倍，量比會失真。）
    """
    data = _get_json("https://www.tpex.org.tw/www/zh-tw/afterTrading/otc"
                     f"?date={day:%Y/%m/%d}&type=EW&response=json")
    tables = data.get("tables") or []
    if not tables or not tables[0].get("data"):
        return []

    fields, rows = tables[0]["fields"], []
    for r in tables[0]["data"]:
        code, name, o, h, l, c, vol = _pick(fields, r, "代號", "名稱", "開盤", "最高", "最低", "收盤", "成交股數")
        code = code.strip()
        if is_stock(code) and _num(c) is not None:
            rows.append({"date": day.isoformat(), "code": code, "name": name.strip(), "market": "上櫃",
                         "open": _num(o), "high": _num(h), "low": _num(l), "close": _num(c),
                         "volume": _num(vol)})
    return rows


def twse_valuation(day: date) -> dict[str, dict]:
    """上市股票某一天的本益比、股價淨值比、殖利率。還沒公布時回傳空 dict。"""
    data = _get_json("https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d"
                     f"?date={day:%Y%m%d}&selectType=ALL&response=json")
    if data.get("stat") != "OK":
        return {}
    fields = data["fields"]
    out = {}
    for r in data.get("data", []):
        code, pe, pb, dy = _pick(fields, r, "證券代號", "本益比", "股價淨值比", "殖利率(%)")
        out[code.strip()] = {"pe": _num(pe), "pb": _num(pb), "yield": _num(dy)}
    return out


def tpex_valuation(day: date) -> dict[str, dict]:
    """上櫃股票最新一天的本益比、股價淨值比、殖利率；資料日期不是 day 時回傳空 dict。"""
    data = _get_json("https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis")
    roc_day = f"{day.year - 1911}{day:%m%d}"
    out = {}
    for item in data:
        if item.get("Date") != roc_day:
            continue
        out[item["SecuritiesCompanyCode"].strip()] = {
            "pe": _num(item.get("PriceEarningRatio")),
            "pb": _num(item.get("PriceBookRatio")),
            "yield": _num(item.get("YieldRatio")),
        }
    return out


def _find(fields: list[str], *keywords: str) -> int | None:
    """欄位名稱同時包含所有關鍵字的第一個欄位位置；找不到回傳 None。"""
    for i, f in enumerate(fields):
        if all(k in f for k in keywords):
            return i
    return None


def twse_institutional(day: date) -> dict[str, list[float]]:
    """上市股票某一天三大法人買賣超（股）：{代號: [外資, 投信, 自營商]}。沒資料或格式不符時回傳空 dict。"""
    data = _get_json("https://www.twse.com.tw/rwd/zh/fund/T86"
                     f"?date={day:%Y%m%d}&selectType=ALL&response=json")
    if data.get("stat") != "OK":
        return {}
    fields = [f.strip() for f in data.get("fields", [])]
    idx = [_find(fields, "證券代號"), _find(fields, "外", "買賣超"),
           _find(fields, "投信", "買賣超"), _find(fields, "自營商買賣超")]
    if None in idx:
        return {}
    out = {}
    for r in data.get("data", []):
        code = r[idx[0]].strip()
        vals = [_num(r[i]) for i in idx[1:]]
        if is_stock(code) and None not in vals:
            out[code] = vals
    return out


def tpex_institutional(day: date) -> dict[str, list[float]]:
    """上櫃股票某一天三大法人買賣超（股）。openapi 只提供最新一天，資料日期不是 day 時回傳空 dict。"""
    data = _get_json("https://www.tpex.org.tw/openapi/v1/tpex_3insti_daily_trading")
    roc_day = f"{day.year - 1911}{day:%m%d}"
    out = {}
    for item in data:
        if item.get("Date") != roc_day:
            continue
        keys = list(item)

        def pick(*kw):
            k = next((k for k in keys if all(w.lower() in k.lower() for w in kw)), None)
            return _num(item.get(k)) if k else None
        vals = [pick("foreign", "diff"), pick("investmenttrust", "diff"), pick("dealers", "diff")]
        code = str(item.get("SecuritiesCompanyCode", "")).strip()
        if is_stock(code) and None not in vals:
            out[code] = vals
    return out


def roc_to_iso(text) -> str | None:
    """民國日期 '115年10月28日'、'1151028'、'115/10/28' → '2026-10-28'；無法解析回傳 None。"""
    digits = re.findall(r"\d+", str(text))
    try:
        if len(digits) >= 3:
            y, m, d = (int(x) for x in digits[:3])
        elif len(digits) == 1 and len(digits[0]) in (6, 7):
            s = digits[0]
            y, m, d = int(s[:-4]), int(s[-4:-2]), int(s[-2:])
        else:
            return None
        return date(y + 1911 if y < 1911 else y, m, d).isoformat()
    except ValueError:
        return None


def _exdiv_kind(text) -> str | None:
    text = str(text)
    if "權" in text and "息" in text:
        return "權息"
    return "息" if "息" in text else "權" if "權" in text else None


def twse_exdiv() -> dict[str, dict]:
    """上市除權息預告：{代號: {date, kind, amount}}；amount 為「權值+息值」（元／股）。沒資料或格式不符時回傳空 dict。"""
    data = _get_json("https://www.twse.com.tw/rwd/zh/exRight/TWT48U?response=json")
    fields = [f.strip() for f in data.get("fields", [])]
    idx = [_find(fields, "資料日期"), _find(fields, "股票代號"), _find(fields, "權/息"), _find(fields, "權值")]
    if None in idx[:3]:
        return {}
    out = {}
    for r in data.get("data", []):
        code, iso, kind = str(r[idx[1]]).strip(), roc_to_iso(r[idx[0]]), _exdiv_kind(r[idx[2]])
        if is_stock(code) and iso and kind:
            out[code] = {"date": iso, "kind": kind, "amount": _num(r[idx[3]]) if idx[3] is not None else None}
    return out


def tpex_exdiv() -> dict[str, dict]:
    """上櫃除權息預告：以欄位名稱關鍵字比對，格式不符時回傳空 dict。"""
    data = _get_json("https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost")
    out = {}
    for item in data if isinstance(data, list) else []:
        def key(*kw):
            return next((k for k in item if all(w.lower() in k.lower() for w in kw)), None)
        k_code, k_date = key("code"), key("date")
        k_kind = next((k for k in item if _exdiv_kind(item[k])), None)
        k_amt = key("dividend") or key("value")
        if not (k_code and k_date and k_kind):
            continue
        code, iso, kind = str(item[k_code]).strip(), roc_to_iso(item[k_date]), _exdiv_kind(item[k_kind])
        if is_stock(code) and iso and kind:
            out[code] = {"date": iso, "kind": kind, "amount": _num(item.get(k_amt)) if k_amt else None}
    return out


# 公司基本資料的「產業別」代碼 → 名稱（證交所／櫃買中心共用）
INDUSTRY_NAMES = {
    "01": "水泥工業", "02": "食品工業", "03": "塑膠工業", "04": "紡織纖維", "05": "電機機械",
    "06": "電器電纜", "08": "玻璃陶瓷", "09": "造紙工業", "10": "鋼鐵工業", "11": "橡膠工業",
    "12": "汽車工業", "14": "建材營造", "15": "航運業", "16": "觀光餐旅", "17": "金融保險",
    "18": "貿易百貨", "19": "綜合", "20": "其他", "21": "化學工業", "22": "生技醫療",
    "23": "油電燃氣", "24": "半導體業", "25": "電腦及週邊設備", "26": "光電業", "27": "通信網路業",
    "28": "電子零組件", "29": "電子通路業", "30": "資訊服務業", "31": "其他電子業", "35": "文化創意業",
    "36": "運動休閒", "37": "居家生活", "38": "其他", "91": "存託憑證",
}


def industry_name(raw) -> str | None:
    """產業別欄位可能是代碼（'24'）或中文名稱；回傳中文名稱，空值回傳 None。"""
    text = str(raw or "").strip()
    if not text:
        return None
    return INDUSTRY_NAMES.get(text.zfill(2), None) if text.isdigit() else text


def _industry_rows(data) -> dict[str, str]:
    """從公司基本資料列表以欄位名稱關鍵字比對（代號、產業別），格式不符時回傳空 dict。"""
    out = {}
    for item in data if isinstance(data, list) else []:
        k_code = next((k for k in item if "代號" in k or "code" in k.lower()), None)
        k_ind = next((k for k in item if "產業" in k or "industry" in k.lower()), None)
        if not (k_code and k_ind):
            continue
        code, name = str(item[k_code]).strip(), industry_name(item[k_ind])
        if is_stock(code) and name:
            out[code] = name
    return out


def twse_industries() -> dict[str, str]:
    """上市公司產業別：{代號: 產業名稱}。"""
    return _industry_rows(_get_json("https://openapi.twse.com.tw/v1/opendata/t187ap03_L"))


def tpex_industries() -> dict[str, str]:
    """上櫃公司產業別：{代號: 產業名稱}。"""
    return _industry_rows(_get_json("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O"))


def _alert_rows(data, flag: str) -> dict[str, dict]:
    """注意股／處置股公告：以欄位名稱關鍵字比對代號與處置期間，格式不符時回傳空 dict。
    回傳 {代號: {"flag": 注意|處置, "until": 處置結束日（注意股為 None）}}。"""
    out = {}
    for item in data if isinstance(data, list) else []:
        if not isinstance(item, dict):
            continue
        k_code = next((k for k in item if "代號" in k or k.lower() in ("code", "securitiescompanycode")
                       or "code" in k.lower()), None)
        code = str(item.get(k_code, "")).strip() if k_code else ""
        if not is_stock(code):
            continue
        until = None
        if flag == "處置":
            k_period = next((k for k in item if "期間" in k or "period" in k.lower()), None)
            parts = re.split(r"[~～－—\-至]", str(item.get(k_period, ""))) if k_period else []
            until = roc_to_iso(parts[-1]) if len(parts) >= 2 else None
        out[code] = {"flag": flag, "until": until}
    return out


def twse_alerts() -> dict[str, dict]:
    """上市注意股、處置股；處置優先（同一檔兩者皆有時只留處置）。"""
    out = _alert_rows(_get_json("https://openapi.twse.com.tw/v1/announcement/notice"), "注意")
    out.update(_alert_rows(_get_json("https://openapi.twse.com.tw/v1/announcement/punish"), "處置"))
    return out


def tpex_alerts() -> dict[str, dict]:
    """上櫃注意股、處置股；處置優先。"""
    out = _alert_rows(_get_json("https://www.tpex.org.tw/openapi/v1/tpex_trading_warning_information"), "注意")
    out.update(_alert_rows(_get_json("https://www.tpex.org.tw/openapi/v1/tpex_disposal_information"), "處置"))
    return out


def _revenue_rows(data) -> dict[str, dict]:
    """月營收公開資料：以欄位名稱關鍵字比對代號、資料年月、去年同月增減(%)、上月比較增減(%)。
    回傳 {代號: {"yoy": 年增率, "mom": 月增率, "month": "YYYY-MM"}}；格式不符時回傳空 dict。"""
    out = {}
    for item in data if isinstance(data, list) else []:
        if not isinstance(item, dict):
            continue
        k_code = next((k for k in item if "代號" in k), None)
        k_yoy = next((k for k in item if "去年同月增減" in k), None)
        k_mom = next((k for k in item if "上月比較增減" in k), None)
        k_month = next((k for k in item if "資料年月" in k), None)
        code = str(item.get(k_code, "")).strip() if k_code else ""
        if not is_stock(code) or not (k_yoy or k_mom):
            continue
        yoy = _num(item.get(k_yoy)) if k_yoy else None
        mom = _num(item.get(k_mom)) if k_mom else None
        if yoy is None and mom is None:
            continue
        month = None
        m = re.fullmatch(r"(\d{2,3})(\d{2})", str(item.get(k_month, "")).strip()) if k_month else None
        if m:
            month = f"{int(m.group(1)) + 1911}-{m.group(2)}"
        out[code] = {"yoy": yoy, "mom": mom, "month": month}
    return out


def twse_revenue() -> dict[str, dict]:
    """上市公司最新月營收年增／月增率。"""
    return _revenue_rows(_get_json("https://openapi.twse.com.tw/v1/opendata/t187ap05_L"))


def tpex_revenue() -> dict[str, dict]:
    """上櫃公司最新月營收年增／月增率。"""
    return _revenue_rows(_get_json("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O"))


def _margin_from_fields(fields: list[str], rows: list[list]) -> dict[str, dict]:
    """依欄位順序解析融資融券：融資、融券各有一組「前日餘額／今日餘額」，第一組為融資、第二組為融券。
    回傳 {代號: {margin, margin_chg, short}}（單位：張）。欄位對不上時回傳空 dict。"""
    fields = [f.strip() for f in fields]
    code_i = _find(fields, "代號")
    today_idx = [i for i, f in enumerate(fields) if "今日餘額" in f]
    prev_idx = [i for i, f in enumerate(fields) if "前日餘額" in f]
    if code_i is None or len(today_idx) < 2 or len(prev_idx) < 2:
        return {}
    out = {}
    for r in rows:
        code = str(r[code_i]).strip()
        margin, margin_prev, short = _num(r[today_idx[0]]), _num(r[prev_idx[0]]), _num(r[today_idx[1]])
        if is_stock(code) and None not in (margin, margin_prev, short):
            out[code] = {"margin": margin, "margin_chg": margin - margin_prev, "short": short}
    return out


def twse_margin(day: date) -> dict[str, dict]:
    """上市股票某一天的融資融券餘額（張）。沒資料或格式不符時回傳空 dict。"""
    data = _get_json("https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN"
                     f"?date={day:%Y%m%d}&selectType=STOCK&response=json")
    if data.get("stat") != "OK":
        return {}
    tables = data.get("tables") or [data]
    for t in tables:
        out = _margin_from_fields(t.get("fields", []), t.get("data", []))
        if out:
            return out
    return {}


def tpex_margin(day: date) -> dict[str, dict]:
    """上櫃股票融資融券餘額（張）；openapi 欄位以關鍵字比對，資料日期不是 day 或格式不符時回傳空 dict。"""
    data = _get_json("https://www.tpex.org.tw/openapi/v1/tpex_margin_balance")
    roc_day = f"{day.year - 1911}{day:%m%d}"
    out = {}
    for item in data if isinstance(data, list) else []:
        if item.get("Date") not in (None, roc_day):
            continue
        keys = list(item)

        def pick(*kw):
            k = next((k for k in keys if all(w.lower() in k.lower() for w in kw)), None)
            return _num(item.get(k)) if k else None
        margin, prev, short = pick("margin", "balance"), pick("margin", "previous"), pick("short", "balance")
        code = str(item.get("SecuritiesCompanyCode", "")).strip()
        if is_stock(code) and None not in (margin, prev, short):
            out[code] = {"margin": margin, "margin_chg": margin - prev, "short": short}
    return out
