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
        "function cleanHoldings(){return {};}function cleanTargets(){return {};}function cleanNotes(){return {};}function cleanGroups(){return {names:[],map:{}};}\n"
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


def test_peer_stats_median_and_rank():
    """同業比較：中位數、百分位、樣本不足與負本益比排除（需要 node，沒有就略過）。"""
    import shutil
    import subprocess
    import pytest

    node = shutil.which("node")
    if not node:
        pytest.skip("no node")
    src = (APP / "app.js").read_text(encoding="utf-8")
    start = src.index("const PEER_MIN")
    end = src.index("let peerStats")
    js = (
        src[start:end]
        + """
const L=[10,12,14,16,18].map((pe,i)=>({industry:'A',pe,yield:i,ret_20d:null}));
L.push({industry:'A',pe:-3,yield:null,ret_20d:null},{industry:'其他',pe:5},{industry:'B',pe:5});
const st=buildPeerStats(L);
if(st.has('其他'))throw new Error('other');
if(st.get('A').pe.length!==5)throw new Error('neg pe');
const r=peerRank(st.get('A').pe,10,'low',true);
if(r.median!==14||r.pct!==20)throw new Error(JSON.stringify(r));
if(peerRank(st.get('A').pe,18,'low',true).pct!==100)throw new Error('worst');
if(peerRank(st.get('B').pe,5,'low',true)!==null)throw new Error('small');
if(peerRank(st.get('A').pe,-1,'low',true)!==null)throw new Error('negv');
console.log('ok');
"""
    )
    out = subprocess.run([node, "-e", js], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr


def test_signal_list():
    """自選訊號徽章：四種訊號與資料不足時不顯示（需要 node，沒有就略過）。"""
    import shutil
    import subprocess
    import pytest

    node = shutil.which("node")
    if not node:
        pytest.skip("no node")
    src = (APP / "app.js").read_text(encoding="utf-8")
    start = src.index("function signalList")
    end = src.index("function signalBadges")
    js = (
        src[start:end]
        + """
const n=s=>signalList(s).map(x=>x[0]).join();
if(n({kd_cross:true,macd_cross:true,vol_ratio:2.5})!=='KD 金叉,MACD 金叉,爆量')throw new Error('a');
if(n({vol_ratio:1.9})!=='')throw new Error('b');
if(n({ma20:10,spark:[11,9.5]})!=='跌破月線')throw new Error('c');
if(n({ma20:10,spark:[9,9.5]})!=='')throw new Error('d');
if(n({spark:[11,9.5]})!==''||n({ma20:10,spark:[9]})!=='')throw new Error('e');
console.log('ok');
"""
    )
    out = subprocess.run([node, "-e", js], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
