"""檢查 service worker 預快取清單與 manifest 圖示都存在於 app/。"""
import json
import re
from pathlib import Path

APP = Path(__file__).resolve().parent.parent / "app"


def test_sw_precache_files_exist():
    src = (APP / "sw.js").read_text(encoding="utf-8")
    block = re.search(r"PRECACHE = \[(.*?)\]", src, re.S).group(1)
    files = re.findall(r"'([^']+)'", block)
    assert files
    for f in files:
        assert (APP / f).exists(), f


def test_manifest_icons_exist():
    manifest = json.loads((APP / "manifest.json").read_text(encoding="utf-8"))
    for icon in manifest["icons"]:
        assert (APP / icon["src"]).exists(), icon["src"]


def test_share_rule_roundtrip_and_rejects_bad_input():
    """分享連結：編碼／解碼往返成功；非法資料被拒絕（需要 node，沒有就略過）。"""
    import shutil
    import subprocess
    import pytest

    node = shutil.which("node")
    if not node:
        pytest.skip("no node")
    src = (APP / "app.js").read_text(encoding="utf-8")
    start = src.index("const SHARE_MAX_LEN")
    end = src.index("function shareRule")
    start_pb = src.index("// 匯出 / 匯入格式")
    end_pb = src.index("// ── 規則邏輯")
    js = (
        "const FIELDS={yield:{label:'殖利率'},k:{label:'K'}};\n"
        "function cleanHoldings(){return {};}function cleanTargets(){return {};}function cleanNotes(){return {};}\n"
        + src[start_pb:end_pb] + src[start:end]
        + """
const r={name:'高殖利率 測試',conditions:[{field:'yield',op:'>=',value:5}],sort:{field:'yield',dir:'desc'},limit:10};
const back=decodeRule(encodeRule(r));
if(JSON.stringify(back)!==JSON.stringify(r)) throw new Error('roundtrip');
if(decodeRule('!!!')!==null) throw new Error('bad1');
const evil=encodeRule({name:'x',conditions:[{field:'__proto__',op:'>=',value:1}],sort:{field:'yield',dir:'asc'}});
if(decodeRule(evil)!==null) throw new Error('bad2');
console.log('ok');
"""
    )
    out = subprocess.run([node, "-e", js], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
