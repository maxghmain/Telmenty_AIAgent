# -*- coding: utf-8 -*-
"""
============================================================================
สะพานเชื่อมต่อ Exness MT5 แบบ Headless ผ่าน Python (electron/mt5Bridge.py)
============================================================================
บริบททางธุรกิจ:
  - รับคำสั่ง JSON ผ่าน stdin จาก Electron Main Process (mt5Bridge.cjs)
    เพื่อส่งออเดอร์ BUY/SELL/SL/TP และตรวจสอบสถานะพอร์ต Exness MT5
    โดยผู้ใช้ไม่จำเป็นต้องเปิดหน้าจอ UI ของ MT5 ค้างไว้ (ย่อลง Tray ได้)
  - รองรับการจับคู่ชื่อ Symbol ของ Exness อัตโนมัติ (เช่น XAUUSDm / XAUUSD, USDJPYm / USDJPY)
  - หากยังไม่ได้ติดตั้งแพ็กเกจ MetaTrader5 หรือยังไม่ได้เปิด MT5 จะคืน JSON แจ้งสถานะชัดเจน

ประวัติการพัฒนา (Change Log):
  - 2026-11-30 | Thanaphon Phetsuwan | สร้าง Exness MT5 Python Bridge (v2.33.0)
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from typing import Any, Dict, List, Optional


def _ensure_utf8_stdio() -> None:
    """บังคับ stdin/stdout เป็น UTF-8 เพื่อไม่ให้ภาษาไทยหรือข้อความ Error เพี้ยนบน Windows (RULE-8)"""
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")


def _get_mt5_pids() -> set[int]:
    """ค้นหา PID ของ Process MetaTrader 5 (terminal64.exe) ทั้งหมดบน Windows (1 ธ.ค. ผู้ใช้สั่ง)"""
    pids: set[int] = set()
    if sys.platform != "win32":
        return pids
    try:
        import ctypes
        from ctypes import wintypes

        TH32CS_SNAPPROCESS = 0x00000002

        class PROCESSENTRY32W(ctypes.Structure):
            _fields_ = [
                ("dwSize", wintypes.DWORD),
                ("cntUsage", wintypes.DWORD),
                ("th32ProcessID", wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.c_void_p),
                ("th32ModuleID", wintypes.DWORD),
                ("cntThreads", wintypes.DWORD),
                ("th32ParentProcessID", wintypes.DWORD),
                ("pcPriClassBase", ctypes.c_long),
                ("dwFlags", wintypes.DWORD),
                ("szExeFile", wintypes.WCHAR * 260),
            ]

        kernel32 = ctypes.windll.kernel32
        snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snap == -1:
            return pids
        try:
            entry = PROCESSENTRY32W()
            entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
            ok = kernel32.Process32FirstW(snap, ctypes.byref(entry))
            while ok:
                exe = str(entry.szExeFile or "").lower()
                if exe in ("terminal64.exe", "terminal.exe", "metatrader64.exe"):
                    pids.add(int(entry.th32ProcessID))
                ok = kernel32.Process32NextW(snap, ctypes.byref(entry))
        finally:
            kernel32.CloseHandle(snap)
    except Exception:
        pass
    return pids


def _get_process_exe_path(pid: int) -> str:
    """อ่าน Path เต็มของ .exe จาก PID คืนค่าว่างถ้าอ่านไม่ได้ เช่น Process รันด้วยสิทธิ์ Administrator (16 ธ.ค. 2026 ผู้ใช้สั่ง)"""
    if sys.platform != "win32":
        return ""
    try:
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32")
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.QueryFullProcessImageNameW.argtypes = [
            wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
        ]
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel32.OpenProcess(0x1000, False, int(pid))  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return ""
        try:
            buf = ctypes.create_unicode_buffer(1024)
            size = wintypes.DWORD(1024)
            if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
                return buf.value or ""
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        pass
    return ""


def _norm_win_path(p: str) -> str:
    return os.path.normcase(os.path.normpath(str(p))) if p else ""


def _mt5_pids_for_path(terminal_path: str, include_unknown: bool = False) -> set[int]:
    """
    คืนเฉพาะ PID ของ terminal64.exe ที่เป็นของโปรไฟล์นี้ (เทียบ Path เต็ม) เพื่อไม่ให้บัญชีหนึ่งไปเปิด/kill/กดปุ่ม MT5 ของอีกบัญชี (16 ธ.ค. 2026 ผู้ใช้สั่ง)
    include_unknown=True ใช้ตอนถามว่า "รันอยู่ไหม" (กันเปิดซ้ำ), False ใช้ตอนจะ kill (ไม่แน่ใจ = ไม่แตะ)
    """
    pids = _get_mt5_pids()
    if not terminal_path:
        return pids if include_unknown else set()
    target = _norm_win_path(terminal_path)
    matched: set[int] = set()
    for pid in pids:
        exe = _get_process_exe_path(pid)
        if not exe:
            if include_unknown:
                matched.add(pid)
        elif _norm_win_path(exe) == target:
            matched.add(pid)
    return matched


def _is_isolated_profile_path(terminal_path: str) -> bool:
    low = str(terminal_path or "").lower()
    return ".telmenty" in low and "profiles" in low


def _start_continuous_mt5_hider(interval_sec: float = 1.5) -> None:
    """เธรดเบื้องหลังทำงานตลอดอายุของ Daemon คอยเช็คและซ่อนหน้าต่าง MT5 (SW_HIDE) ทุก 1.5 วินาที ไม่ให้ UI เด้งขึ้นมา (16 ธ.ค. 2026 ผู้ใช้สั่ง)"""
    if sys.platform != "win32":
        return
    try:
        import threading

        def _forever_loop() -> None:
            while True:
                _hide_mt5_windows()
                time.sleep(max(0.5, float(interval_sec)))

        t = threading.Thread(target=_forever_loop, daemon=True)
        t.start()
    except Exception:
        pass


def _start_hide_mt5_guard(duration_sec: float = 10.0, interval_sec: float = 0.15) -> None:
    """เธรดเบื้องหลังคอยซ่อนหน้าต่าง MT5 (SW_HIDE) ระหว่างที่ mt5.initialize() กำลังบูต เพื่อไม่ให้ UI เด้งบนเครื่องใหม่ (16 ธ.ค. 2026 ผู้ใช้สั่ง)"""
    if sys.platform != "win32":
        return
    try:
        import threading

        def _guard_loop() -> None:
            deadline = time.monotonic() + max(1.0, float(duration_sec))
            while time.monotonic() < deadline:
                _hide_mt5_windows()
                time.sleep(max(0.05, float(interval_sec)))

        t = threading.Thread(target=_guard_loop, daemon=True)
        t.start()
    except Exception:
        pass


# (Path, PID ที่มีอยู่ก่อนแล้ว) ระหว่างที่ mt5.initialize() อาจกำลังเปิด Terminal เอง ตัวที่โผล่มาใหม่ที่ Path นี้นับว่า Telmenty เปิด
_pending_launch: Optional[tuple] = None


def _process_created(pid: int) -> int:
    """เวลาเริ่มของ Process (FILETIME) ใช้คู่กับ Path เพื่อกัน PID ถูกใช้ซ้ำ คืน 0 ถ้าอ่านไม่ได้"""
    if sys.platform != "win32":
        return 0
    try:
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32")
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel32.OpenProcess(0x1000, False, int(pid))
        if not handle:
            return 0
        try:
            times = [wintypes.FILETIME() for _ in range(4)]
            if not kernel32.GetProcessTimes(handle, *[ctypes.byref(t) for t in times]):
                return 0
        finally:
            kernel32.CloseHandle(handle)
        return (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
    except Exception:
        return 0


def _owned_mt5_pids() -> set[int]:
    """PID ของ terminal64.exe ที่ Telmenty เป็นคนเปิด (เกณฑ์เดียวกับตอนปิดโปรแกรมใน mt5Bridge.cjs)"""
    trading_dir = os.path.join(os.path.expanduser("~"), ".telmenty", "trading")
    profiles_root = _norm_win_path(os.path.join(trading_dir, "profiles")) + os.sep
    owned_dir = os.path.join(trading_dir, "mt5-owned")
    pending = _pending_launch
    owned: set[int] = set()
    for pid in _get_mt5_pids():
        exe = _norm_win_path(_get_process_exe_path(pid))
        if not exe:
            continue
        if exe.startswith(profiles_root) or (pending and exe == pending[0] and pid not in pending[1]):
            owned.add(pid)
            continue
        try:
            with open(os.path.join(owned_dir, f"{int(pid)}.json"), "r", encoding="utf-8") as fh:
                rec = json.load(fh)
            if _norm_win_path(str(rec["exe"])) == exe and abs(_process_created(pid) - int(rec["created"])) < 10_000_000:
                owned.add(pid)
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return owned


def _hide_mt5_windows() -> int:
    """
    ซ่อนหน้าต่างของ MT5 ที่ Telmenty เปิดเองเท่านั้น (17 ธ.ค. 2026 ผู้ใช้สั่ง)
    ตัดสินจาก PID อย่างเดียว ห้ามเทียบ Class หรือชื่อหน้าต่าง เพราะจะโดน MT5 ของผู้ใช้ และแท็บเบราว์เซอร์ที่มีคำว่า MetaTrader 5
    """
    if sys.platform != "win32":
        return 0
    hidden_count = 0
    try:
        import ctypes
        from ctypes import wintypes

        owned_pids = _owned_mt5_pids()
        if not owned_pids:
            return 0
        user32 = ctypes.windll.user32
        enum_proc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

        def _cb(hwnd: int, _lparam: int) -> bool:
            nonlocal hidden_count
            if not user32.IsWindowVisible(hwnd):
                return True
            pid_val = wintypes.DWORD(0)
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid_val))
            if int(pid_val.value) in owned_pids:
                user32.ShowWindow(hwnd, 0)  # SW_HIDE
                user32.SetWindowPos(hwnd, 0, -32000, -32000, 0, 0, 0x0001 | 0x0004 | 0x0010)
                hidden_count += 1
            return True

        user32.EnumWindows(enum_proc(_cb), 0)
    except Exception:
        pass
    return hidden_count


_last_algo_enable_attempt_ts: float = 0.0
_last_zombie_kill_ts: float = 0.0


def _kill_zombie_mt5_pids(pids: set[int]) -> int:
    """ปิดเฉพาะ PID ของ terminal64.exe ที่ค้างไม่ตอบ IPC ด้วย Win32 TerminateProcess (ไม่ผ่าน Shell) (4 ธ.ค. ผู้ใช้สั่ง)"""
    if sys.platform != "win32" or not pids:
        return 0
    killed = 0
    try:
        import ctypes
        PROCESS_TERMINATE = 0x0001
        kernel32 = ctypes.windll.kernel32
        for pid in pids:
            if pid <= 0:
                continue
            handle = kernel32.OpenProcess(PROCESS_TERMINATE, False, int(pid))
            if handle:
                try:
                    if kernel32.TerminateProcess(handle, 1):
                        killed += 1
                finally:
                    kernel32.CloseHandle(handle)
    except Exception:
        pass
    return killed


def _enable_algo_trading_via_win32(mt5: Any) -> bool:
    """เปิดปุ่ม Algo Trading บน MT5 ที่ซ่อนอยู่เบื้องหลังอัตโนมัติด้วย WM_COMMAND 32851 (1 ธ.ค. ผู้ใช้สั่ง)"""
    global _last_algo_enable_attempt_ts
    term_info = mt5.terminal_info()
    if term_info is not None and bool(getattr(term_info, "trade_allowed", False)):
        return True
    if sys.platform != "win32":
        return False
    # หน่วงเวลาขั้นต่ำ 10 วินาทีต่อการพยายามเปิดปุ่ม Algo Trading เพื่อไม่ให้วน Sleep 0.35s ทุกคำสั่ง Daemon (3 ธ.ค. แก้ Timeout VPS)
    now_ts = time.monotonic()
    if now_ts - _last_algo_enable_attempt_ts < 10.0:
        return False
    _last_algo_enable_attempt_ts = now_ts
    hdesk = None
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        WM_COMMAND = 0x0111
        CMD_ALGO_TRADING = 32851
        # ปุ่ม Algo Trading เป็น Toggle: ส่งให้เฉพาะ Terminal ที่ Daemon นี้เชื่อมต่ออยู่ ถ้าระบุไม่ได้ให้ไม่กดเลย (16 ธ.ค. 2026 ผู้ใช้สั่ง)
        own_dir = _norm_win_path(str(getattr(term_info, "path", "") or ""))
        if not own_dir:
            return False
        mt5_pids = {
            pid for pid in _get_mt5_pids()
            if _norm_win_path(os.path.dirname(_get_process_exe_path(pid))) == own_dir
        }
        if not mt5_pids:
            return False
        targets: List[int] = []

        @ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
        def _collect_cb(hwnd: int, _lparam: int) -> bool:
            buf = ctypes.create_unicode_buffer(256)
            user32.GetClassNameW(hwnd, buf, 256)
            if "MetaQuotes::MetaTrader::5" in (buf.value or ""):
                pid_val = wintypes.DWORD(0)
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid_val))
                if int(pid_val.value) in mt5_pids:
                    targets.append(hwnd)
            return True

        user32.EnumWindows(_collect_cb, 0)

        for hwnd in dict.fromkeys(targets):
            user32.PostMessageW(hwnd, WM_COMMAND, CMD_ALGO_TRADING, 0)
            time.sleep(0.35)
            ti = mt5.terminal_info()
            if ti is not None and bool(getattr(ti, "trade_allowed", False)):
                return True
    except Exception:
        pass
    finally:
        if hdesk:
            try:
                import ctypes
                ctypes.windll.user32.CloseDesktop(hdesk)
            except Exception:
                pass
    ti = mt5.terminal_info()
    return bool(getattr(ti, "trade_allowed", False)) if ti is not None else False


def _record_owned_terminal(pid: int, terminal_path: str) -> None:
    """จดว่า Telmenty เป็นคนเปิด terminal64.exe ตัวนี้ ใช้ตัดสินทั้งการซ่อนหน้าต่างและการปิดตอนออกจากโปรแกรม (17 ธ.ค. 2026 ผู้ใช้สั่ง)"""
    if sys.platform != "win32" or pid <= 0 or not terminal_path:
        return
    created = _process_created(pid)
    if not created:
        return
    try:
        owned_dir = os.path.join(os.path.expanduser("~"), ".telmenty", "trading", "mt5-owned")
        os.makedirs(owned_dir, exist_ok=True)
        with open(os.path.join(owned_dir, f"{int(pid)}.json"), "w", encoding="utf-8") as fh:
            json.dump({"exe": os.path.abspath(terminal_path), "created": str(created)}, fh)
    except OSError:
        pass


def _write_hub_start_config(terminal_path: str, login: Any, password: str, server: str) -> str:
    """
    MT5 ที่เพิ่งก๊อปให้ User Hub ยังไม่มีบัญชี เปิดเปล่าๆ จะค้างที่หน้าต่าง "Open an Account" และไม่ตอบ IPC (-10004/-10005)
    จึงต้องส่งบัญชีให้ทาง /config ตั้งแต่ตอนเปิด ไฟล์นี้มีรหัสผ่าน ผู้เรียกต้องลบทิ้งทันทีที่เปิดเสร็จ (17 ธ.ค. 2026 ผู้ใช้สั่ง)
    """
    login_s = str(login or "").strip()
    if not login_s.isdigit() or not password or not server:
        return ""
    if any(ch in password + server for ch in "\r\n\x00"):
        return ""
    ini = os.path.join(os.path.dirname(terminal_path), "hub-start.ini")
    with open(ini, "w", encoding="utf-16") as fh:
        fh.write(f"[Common]\nLogin={login_s}\nPassword={password}\nServer={server}\nNewsEnable=0\n[Experts]\nEnabled=1\n")
    return ini


def _remove_hub_start_config(ini: str) -> None:
    if ini:
        try:
            os.remove(ini)
        except OSError:
            pass


def _hub_terminal_is_young(pids: set[int], max_age_sec: float = 300.0) -> bool:
    """MT5 ที่เพิ่งก๊อปใช้เวลา compile หลายนาทีตอนเปิดครั้งแรก ห้ามตัดสินว่าค้างแล้ว kill ระหว่างนั้น"""
    now_filetime = int((time.time() + 11644473600) * 10_000_000)
    return any(0 < now_filetime - _process_created(pid) < max_age_sec * 10_000_000 for pid in pids)


def _launch_mt5_on_hidden_desktop(terminal_path: str, config_path: str = "") -> Dict[str, Any]:
    """เปิด terminal64.exe แบบ Minimized+Hide บน Desktop ปกติ เพื่อให้ MetaTrader5 Python IPC เชื่อมต่อบน Windows Server/RDP ได้ (3 ธ.ค. แก้ TIMEOUT_KILL)"""
    if not terminal_path:
        return {"ok": False, "error": "ไม่พบ path ของ terminal64.exe"}
    # โปรไฟล์เสริมใต้ .telmenty/trading/profiles/ ต้องเปิดด้วย /portable เพื่อแยก Data Folder ออกจากตัวหลัก 100% (16 ธ.ค. 2026 ผู้ใช้สั่ง)
    is_isolated_profile = _is_isolated_profile_path(terminal_path)
    if _mt5_pids_for_path(terminal_path, include_unknown=not config_path):
        _hide_mt5_windows()
        return {"ok": True, "alreadyRunning": True, "mode": "hidden_existing"}
    if sys.platform != "win32":
        return {"ok": False, "error": "รองรับเฉพาะ Windows"}
    try:
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = 7  # SW_SHOWMINNOACTIVE: ไม่แย่ง Focus และไม่ค้าง Desktop แยก
        cmd: Any = [terminal_path, "/portable"] if is_isolated_profile else [terminal_path]
        if config_path:
            # MT5 ต้องการเครื่องหมายคำพูดเฉพาะส่วน Path หลัง /config: จึงประกอบ Command Line เอง (ไม่ผ่าน Shell)
            cmd = f'"{terminal_path}" /portable /config:"{config_path}"'
        proc = subprocess.Popen(
            cmd,
            startupinfo=si,
            creationflags=0x00000008,  # DETACHED_PROCESS
            close_fds=True,
        )
        _record_owned_terminal(int(proc.pid), terminal_path)
        _hide_mt5_windows()
        return {"ok": True, "pid": int(proc.pid), "mode": "minimized_hidden"}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def _extract_broker_cap(sym_info: Any, tick: Any) -> Dict[str, Any]:
    """คำนวณ Broker Cap (Stops Level, Freeze Level, Spread, Tick Size, Contract Size, Volume Step) รองรับทุก Broker ทั่วโลก (16 ธ.ค. 2026 ผู้ใช้สั่ง)"""
    digits = int(getattr(sym_info, "digits", 2) or 2)
    point = float(getattr(sym_info, "point", 0.01) or 0.01)
    tick_size = float(getattr(sym_info, "trade_tick_size", 0.0) or 0.0)
    if tick_size <= 0:
        tick_size = point
    contract_size = float(getattr(sym_info, "trade_contract_size", 0.0) or 0.0)
    stops_pts = int(getattr(sym_info, "trade_stops_level", 0) or 0)
    freeze_pts = int(getattr(sym_info, "trade_freeze_level", 0) or 0)
    spread = max(0.0, float(tick.ask) - float(tick.bid)) if tick else 0.0
    cap_pts = max(stops_pts, freeze_pts)
    min_stop_dist = round(max((cap_pts * point) + spread * 1.5, point * 50), digits)
    return {
        "digits": digits,
        "point": point,
        "tickSize": tick_size,
        "contractSize": contract_size,
        "stopsLevelPts": stops_pts,
        "freezeLevelPts": freeze_pts,
        "bid": round(float(tick.bid), digits) if tick and float(tick.bid) > 0 else 0.0,
        "ask": round(float(tick.ask), digits) if tick and float(tick.ask) > 0 else 0.0,
        "spread": round(spread, digits),
        "minStopDist": min_stop_dist,
        "volumeMin": float(getattr(sym_info, "volume_min", 0.01) or 0.01),
        "volumeMax": float(getattr(sym_info, "volume_max", 100.0) or 100.0),
        "volumeStep": float(getattr(sym_info, "volume_step", 0.01) or 0.01),
    }


_SYMBOL_CACHE: Dict[str, str] = {}
_SYMBOL_ALIASES: Dict[str, List[str]] = {
    "XAUUSD": ["XAUUSD", "GOLD", "XAU/USD"],
    "BTCUSD": ["BTCUSD", "BTCUSDT", "BITCOIN", "BTC/USD"],
    "ETHUSD": ["ETHUSD", "ETHUSDT", "ETH/USD"],
    "SOLUSD": ["SOLUSD", "SOLUSDT", "SOL/USD"],
    "USDJPY": ["USDJPY", "USD/JPY"],
    "EURUSD": ["EURUSD", "EUR/USD"],
    "GBPUSD": ["GBPUSD", "GBP/USD"],
    "AUDUSD": ["AUDUSD", "AUD/USD"],
}
_BROKER_SUFFIXES: List[str] = [
    "", "m", "c", ".r", ".a", ".i", ".p", ".s", ".z", ".e", ".f", ".b", ".h",
    ".pro", ".raw", ".ecn", ".std", ".micro", "-ECN", "-STD", "pro", "micro", "#", "+", "!", "_"
]


def _resolve_broker_symbol(mt5: Any, base_symbol: str, is_cent: bool = False) -> Optional[str]:
    """ค้นหาชื่อ Symbol จริงบน MT5 ของทุก Broker (Exness, XM, IC Markets, Pepperstone, FBS, Vantage, HFM, OctaFX, RoboForex ฯลฯ)"""
    clean = str(base_symbol or "").upper().strip()
    if not clean:
        return None
    acc = mt5.account_info()
    acc_key = f"{getattr(acc, 'server', '')}:{getattr(acc, 'login', '')}:{clean}"
    cached = _SYMBOL_CACHE.get(acc_key)
    if cached:
        c_info = mt5.symbol_info(cached)
        if c_info is not None:
            if not c_info.visible:
                mt5.symbol_select(cached, True)
            return cached

    aliases = _SYMBOL_ALIASES.get(clean, [clean])
    suffixes = (["c", "", "m", "micro", ".c"] + _BROKER_SUFFIXES) if is_cent else _BROKER_SUFFIXES
    seen: set[str] = set()
    candidates: List[str] = []
    for root in aliases:
        for suf in suffixes:
            cand = f"{root}{suf}"
            if cand not in seen:
                seen.add(cand)
                candidates.append(cand)
        for prefix in ("#", ".", "_"):
            cand_p = f"{prefix}{root}"
            if cand_p not in seen:
                seen.add(cand_p)
                candidates.append(cand_p)

    for sym in candidates:
        info = mt5.symbol_info(sym)
        if info is not None and int(getattr(info, "trade_mode", 0) or 0) != 0:
            if not info.visible:
                mt5.symbol_select(sym, True)
            _SYMBOL_CACHE[acc_key] = sym
            return sym

    # Auto-Discovery Fallback: สแกน Symbol ทั้งหมดบน Server ของ Broker หากใช้ชื่อ/Suffix เฉพาะทางที่ไม่อยู่ใน List (14 ธ.ค. 2026 ผู้ใช้สั่ง)
    try:
        import re
        all_syms = mt5.symbols_get() or []
        patterns = [re.compile(rf"^[#._]?{re.escape(a)}([^A-Z0-9].*|[a-z].*|micro|pro|raw|ecn)?$", re.IGNORECASE) for a in aliases]
        for s_obj in all_syms:
            s_name = str(getattr(s_obj, "name", "") or "")
            if not s_name or int(getattr(s_obj, "trade_mode", 0) or 0) == 0:
                continue
            if any(p.match(s_name) for p in patterns):
                if not s_obj.visible:
                    mt5.symbol_select(s_name, True)
                _SYMBOL_CACHE[acc_key] = s_name
                return s_name
    except Exception:
        pass
    return None


def _resolve_exness_symbol(mt5: Any, base_symbol: str, is_cent: bool = False) -> Optional[str]:
    """Alias คงไว้เพื่อความเข้ากันได้กับโค้ดเดิม — เรียกใช้ _resolve_broker_symbol() รองรับทุก Broker"""
    return _resolve_broker_symbol(mt5, base_symbol, is_cent=is_cent)


def _pending_order_row(o: Any) -> Dict[str, Any]:
    """Pending Order 1 รายการ — ต้องมี orderType และ magic เพราะ Engine ใช้หา Stop Order ของบอทเพื่อยกเลิก (17 ธ.ค. 2026 ผู้ใช้สั่ง)"""
    kind = {2: "BUY_LIMIT", 3: "SELL_LIMIT", 4: "BUY_STOP", 5: "SELL_STOP", 6: "BUY_STOP_LIMIT", 7: "SELL_STOP_LIMIT"}
    return {
        "ticket": int(o.ticket),
        "symbol": str(o.symbol),
        "type": int(o.type),
        "orderType": kind.get(int(o.type), ""),
        "volume": float(o.volume_current),
        "priceOpen": float(o.price_open),
        "sl": float(o.sl),
        "tp": float(o.tp),
        "magic": int(getattr(o, "magic", 0) or 0),
    }


def _send_close_order(mt5: Any, pos: Any, ticket: int, close_price: float) -> Any:
    """ปิดไม้ด้วย Filling Mode ที่โบรกเกอร์รองรับ ลองแบบถัดไปเฉพาะเมื่อตอบ 10030 เหมือนตอนเปิดไม้ (17 ธ.ค. 2026 ผู้ใช้สั่ง)"""
    res = None
    for fm in _get_supported_filling_modes(mt5, mt5.symbol_info(pos.symbol)):
        res = mt5.order_send({
            "action": mt5.TRADE_ACTION_DEAL,
            "symbol": pos.symbol,
            "volume": float(pos.volume),
            "type": mt5.ORDER_TYPE_SELL if pos.type == 0 else mt5.ORDER_TYPE_BUY,
            "position": ticket,
            "price": close_price,
            "deviation": 30,
            "magic": 20261130,
            "comment": "TelmentyAI_Close",
            "type_time": mt5.ORDER_TIME_GTC,
            "type_filling": fm,
        })
        if getattr(res, "retcode", None) != 10030:
            break
    return res


def _get_supported_filling_modes(mt5: Any, sym_info: Any) -> List[int]:
    """อ่าน Filling Mode ที่ Symbol ของโบรกเกอร์นั้นรองรับจริง (ป้องกัน Error 10030 Unsupported filling mode) (14 ธ.ค. 2026 ผู้ใช้สั่ง)"""
    f_mask = int(getattr(sym_info, "filling_mode", 0) or 0)
    modes: List[int] = []
    if f_mask & 2:
        modes.append(mt5.ORDER_FILLING_IOC)
    if f_mask & 1:
        modes.append(mt5.ORDER_FILLING_FOK)
    modes.append(mt5.ORDER_FILLING_RETURN)
    # ใส่ค่าสำรองให้ครบไม่ซ้ำ เผื่อบาง Broker คืน filling_mode = 0
    for fallback_m in (mt5.ORDER_FILLING_IOC, mt5.ORDER_FILLING_FOK, mt5.ORDER_FILLING_RETURN):
        if fallback_m not in modes:
            modes.append(fallback_m)
    return modes


def _hub_path_error(terminal_path: str) -> Optional[Dict[str, Any]]:
    """Hub Trader: คำสั่งของ User เว็บใช้ได้เฉพาะ MT5 ในโฟลเดอร์ profiles/hub_* เท่านั้น ห้ามเกาะ MT5 ของ Admin (17 ธ.ค. 2026 ผู้ใช้สั่ง)"""
    norm = os.path.normpath(str(terminal_path or "")).replace("/", "\\").lower()
    parts = norm.split("\\")
    ok = (
        len(parts) >= 6
        and parts[-1] == "terminal64.exe"
        and parts[-2] == "mt5"
        and parts[-3].startswith("hub_")
        and parts[-4] == "profiles"
        and parts[-5] == "trading"
        and parts[-6] == ".telmenty"
        and os.path.isfile(terminal_path)
    )
    if ok:
        return None
    return {"ok": False, "code": "HUB_PATH_BLOCKED", "error": "ไม่พบ MT5 ของผู้ใช้ Hub คนนี้ ระบบจะไม่ใช้ MT5 ตัวอื่นแทน"}


def _hub_lot_cap(payload: Dict[str, Any], vol_min: float, vol_step: float) -> Any:
    """Lot สูงสุดต่อคำสั่งของ User Hub ที่ Admin ตั้งรายคน (ไม่มีค่า = 0.01) บังคับที่ด่านสุดท้ายก่อนถึงโบรกเกอร์ ไม้สวนก็ห้ามเกิน (17 ธ.ค. 2026 ผู้ใช้สั่ง)"""
    cap = float(payload.get("hubMaxLot") or 0.01)
    cap = round(int(cap / vol_step + 1e-9) * vol_step, 2)
    if cap <= 0 or vol_min > cap:
        return None, {"ok": False, "code": "HUB_LOT_CAP", "error": f"Lot ขั้นต่ำของโบรกเกอร์ ({vol_min}) เกิน Lot สูงสุดที่ Admin อนุญาต ({payload.get('hubMaxLot') or 0.01})"}
    return cap, None


def _hub_account_error(mt5: Any, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Hub Trader: ต้องเป็น Terminal + เลขบัญชีของ User คนนั้นจริง รับ Demo (0) เสมอ และรับบัญชีเงินจริง (2) เฉพาะ User ที่ Admin เปิดสิทธิ์ให้ (17 ธ.ค. 2026 ผู้ใช้สั่ง)"""
    ti = mt5.terminal_info()
    term_dir = _norm_win_path(str(getattr(ti, "path", "") or "")) if ti is not None else ""
    if not term_dir or term_dir != _norm_win_path(os.path.dirname(str(payload.get("path", "") or ""))):
        return {"ok": False, "code": "HUB_PATH_BLOCKED", "error": "MT5 ที่เชื่อมต่ออยู่ไม่ใช่ตัวของผู้ใช้ Hub คนนี้"}
    acc = mt5.account_info()
    if acc is None:
        return {"ok": False, "code": "HUB_NO_ACCOUNT", "error": "ยังอ่านข้อมูลบัญชี MT5 ไม่ได้"}
    if str(int(getattr(acc, "login", 0) or 0)) != str(payload.get("login", "") or "").strip():
        return {"ok": False, "code": "HUB_WRONG_ACCOUNT", "error": "MT5 ล็อกอินอยู่คนละบัญชีกับที่ผู้ใช้กรอก"}
    mode = int(getattr(acc, "trade_mode", -1))
    if mode == 0 or (mode == 2 and payload.get("hubAllowReal") is True):
        return None
    # ถอนสิทธิ์บัญชีจริงแล้วยังต้องดูไม้ ปิดไม้ และยกเลิกไม้ที่วางรอได้ ห้ามเฉพาะการเปิด/วางใหม่ (17 ธ.ค. 2026 แก้จากรีวิว)
    if mode == 2 and str(payload.get("action", "")) in ("order_manager_snapshot", "positions_get", "cancel_pending_order", "close_position"):
        return None
    return {"ok": False, "code": "HUB_DEMO_ONLY", "error": "บัญชีนี้ไม่ใช่ Demo และยังไม่ได้รับสิทธิ์เทรดบัญชีเงินจริง กรุณาติดต่อ Admin"}


def handle_command(payload: Dict[str, Any], keep_alive: bool = False) -> Dict[str, Any]:
    """ประมวลผลคำสั่งจาก Main Process และคืนผลลัพธ์แบบ JSON เสมอ"""
    action = str(payload.get("action", "ping"))
    if action == "hide_mt5":
        hidden = _hide_mt5_windows()
        return {"ok": True, "hiddenCount": hidden}
    if action == "launch_hidden":
        return _launch_mt5_on_hidden_desktop(str(payload.get("path", "") or "").strip())
    try:
        import MetaTrader5 as mt5  # type: ignore
    except ImportError:
        return {
            "ok": False,
            "code": "MT5_PKG_MISSING",
            "error": "ยังไม่ได้ติดตั้งแพ็กเกจ MetaTrader5 ใน Python (กดปุ่มติดตั้งอัตโนมัติใน Telmenty ได้เลย)",
        }

    hub_guard = bool(payload.get("hubGuard")) or str(payload.get("profileId", "") or "").startswith("hub_")
    if hub_guard:
        path_err = _hub_path_error(str(payload.get("path", "") or "").strip())
        if path_err:
            return path_err

    init_kwargs: Dict[str, Any] = {}
    mt5_path = str(payload.get("path", "") or "").strip()
    mt5_login = payload.get("login")
    mt5_password = str(payload.get("password", "") or "")
    mt5_server = str(payload.get("server", "") or "").strip()
    allow_launch = bool(payload.get("allowLaunch", True))
    read_only = bool(payload.get("readOnly", False))
    has_credentials = bool(mt5_login and str(mt5_login).strip().isdigit() and mt5_password)
    if mt5_path and (has_credentials or action != "ping" or allow_launch or bool(_mt5_pids_for_path(mt5_path, include_unknown=True))):
        init_kwargs["path"] = mt5_path
        # โปรไฟล์เสริม: ถ้า mt5.initialize() เป็นฝ่ายเปิด Terminal เอง ต้องเปิดแบบ portable เหมือนกัน
        if _is_isolated_profile_path(mt5_path):
            init_kwargs["portable"] = True
    if mt5_login and str(mt5_login).strip().isdigit():
        init_kwargs["login"] = int(str(mt5_login).strip())
    if mt5_password:
        init_kwargs["password"] = mt5_password
    if mt5_server:
        init_kwargs["server"] = mt5_server
    # กำหนด timeout 10 วินาทีต่อรอบ (สูงสุด 3 รอบ = ~30s) เพื่อรอ MT5 Cold-Start บนเครื่องใหม่โดยไม่โดน Node TIMEOUT_KILL (3 ธ.ค. แก้ Bug ข้ามเครื่อง)
    init_kwargs["timeout"] = 10000

    # ในโหมด --daemon ถ้า MT5 เชื่อมต่อบัญชีเดิม (login/server ตรงกัน) และ terminal_info().connected ยังเป็น True จึงจะข้าม initialize (3 ธ.ค. แก้หลุดแล้วไม่ต่อใหม่)
    already_connected = False
    term_info = mt5.terminal_info() if keep_alive else None
    if keep_alive and term_info is not None and bool(getattr(term_info, "connected", False)):
        if not has_credentials:
            already_connected = True
        else:
            cur_acc = mt5.account_info()
            if cur_acc is not None and int(getattr(cur_acc, "login", 0) or 0) == int(str(mt5_login).strip()):
                cur_server = str(getattr(cur_acc, "server", "") or "").strip().lower()
                if not mt5_server or cur_server == mt5_server.lower():
                    already_connected = True
    if not already_connected:
        # ล้าง IPC Session เก่าใน Daemon ก่อนเชื่อมต่อใหม่ เพื่อป้องกัน Error (-10004, 'No IPC connection') เมื่อสลับบัญชี/Reconnect (15 ธ.ค. 2026 ผู้ใช้สั่ง)
        if keep_alive:
            try:
                mt5.shutdown()
            except Exception:
                pass
        just_launched = False
        hub_ini = ""
        if hub_guard:
            # รอบก่อนอาจถูก Node ตัดเวลากลางทาง ไฟล์ที่มีรหัสผ่านต้องไม่ค้างอยู่
            _remove_hub_start_config(os.path.join(os.path.dirname(mt5_path), "hub-start.ini"))
        # เปิด terminal64.exe บน Hidden Virtual Desktop เฉพาะเมื่อ allow_launch=True เพื่อไม่ให้แอบเปิด UI MT5 รัวๆ ตอนแค่เช็กสถานะ (16 ธ.ค. 2026 ผู้ใช้สั่ง)
        # User Hub นับเฉพาะ Process ที่ Path ตรงแน่ๆ ไม่เช่นนั้น MT5 ของ Admin ที่อ่าน Path ไม่ได้จะทำให้ไม่เปิดตัวของ User
        mt5_running_here = bool(_mt5_pids_for_path(mt5_path, include_unknown=not hub_guard)) if mt5_path else True
        # ห้ามเปิด MT5 = ห้ามเรียก initialize() ด้วย เพราะ initialize() เปิด Terminal เองได้ หรือไปเกาะ Terminal ของบัญชีอื่น
        if not allow_launch and not mt5_running_here:
            return {"ok": False, "code": "MT5_NOT_RUNNING", "error": "MT5 ของบัญชีนี้ยังไม่ได้เปิดอยู่"}
        if not mt5_running_here and allow_launch:
            if hub_guard:
                hub_ini = _write_hub_start_config(mt5_path, mt5_login, mt5_password, mt5_server)
            _launch_mt5_on_hidden_desktop(mt5_path, *([hub_ini] if hub_ini else []))
            just_launched = True
            _hide_mt5_windows()
            _start_hide_mt5_guard(10.0, 0.15)
        initialized = False
        # เก็บ Error จริงของ initialize() ไว้รายงาน เพราะ last_error() หลัง shutdown() จะกลายเป็น -10004 เสมอ และบังสาเหตุอย่างรหัสผิด
        init_err: Any = None
        max_attempts = 4 if (just_launched or has_credentials) else 3
        if just_launched:
            time.sleep(2.5)
        global _last_zombie_kill_ts, _pending_launch
        for attempt in range(max_attempts):
            pids_before_init = _get_mt5_pids()
            # initialize() เปิด Terminal เองได้ถ้ายังไม่มีตัวรันอยู่ ตัวที่เพิ่งโผล่ที่ Path นี้นับว่า Telmenty เปิด
            if mt5_path and "path" in init_kwargs:
                _pending_launch = (_norm_win_path(mt5_path), frozenset(pids_before_init))
            try:
                initialized = mt5.initialize(**init_kwargs)
                if _pending_launch:
                    for new_pid in _mt5_pids_for_path(mt5_path) - pids_before_init:
                        _record_owned_terminal(new_pid, mt5_path)
            finally:
                _pending_launch = None
            _hide_mt5_windows()
            if initialized:
                break
            last_err = mt5.last_error()
            init_err = last_err
            err_code = int(last_err[0]) if isinstance(last_err, tuple) and len(last_err) > 0 else 0
            try:
                mt5.shutdown()
            except Exception:
                pass
            # ถ้า terminal64.exe ค้างซ่อนอยู่ (PID มีแต่ Pipe ไม่ตอบ -10005/-10004/-10003 และ terminal_info เป็น None) ให้ Auto-Kill PID เก่าแล้วเปิดใหม่ 1 ครั้ง (Cooldown 60s) (15 ธ.ค. 2026 เพิ่ม -10004 No IPC connection)
            existing_pids = _mt5_pids_for_path(mt5_path)
            if (
                attempt == 0
                and allow_launch
                and mt5_path
                and existing_pids
                and mt5.terminal_info() is None
                and err_code in (-10005, -10004, -10003)
                and not (hub_guard and _hub_terminal_is_young(existing_pids))
                and (time.monotonic() - _last_zombie_kill_ts) >= 60.0
            ):
                _last_zombie_kill_ts = time.monotonic()
                if _kill_zombie_mt5_pids(existing_pids) > 0:
                    time.sleep(1.0)
                    if hub_guard:
                        hub_ini = _write_hub_start_config(mt5_path, mt5_login, mt5_password, mt5_server)
                    _launch_mt5_on_hidden_desktop(mt5_path, *([hub_ini] if hub_ini else []))
                    just_launched = True
                    time.sleep(2.5)
                    continue
            # รอเฉพาะ Error ที่เกิดจาก IPC/Terminal กำลังบูต (-10005, -10003, -10001, -10004) ถ้าเป็นรหัสผิด/ไม่พบไฟล์ให้ออกทันที
            if attempt + 1 < max_attempts and (just_launched or err_code in (-10005, -10003, -10001, -10004)):
                time.sleep(2.0)
            else:
                break
        _remove_hub_start_config(hub_ini)
        if just_launched or not keep_alive:
            _hide_mt5_windows()
        if not initialized:
            err = init_err if init_err is not None else mt5.last_error()
            if hub_guard and isinstance(err, tuple) and err and err[0] == -6:
                return {
                    "ok": False,
                    "code": "HUB_AUTH_FAILED",
                    "error": f"เปิด MT5 ได้แล้ว แต่เข้าบัญชีไม่ได้ — ตรวจเลขบัญชี รหัสผ่าน และชื่อ Server อีกครั้ง {err}",
                }
            return {
                "ok": False,
                "code": "MT5_NOT_RUNNING",
                "error": f"ไม่สามารถเชื่อมต่อ/เปิด MT5 ได้ (ตรวจสอบ Path, Login, Password, Server): {err}",
            }
        # ยืนยันการ Login บัญชีที่ระบุจริงด้วย mt5.login() หากบัญชีปัจจุบันยังไม่ตรง (15 ธ.ค. 2026 ผู้ใช้สั่ง)
        if has_credentials:
            target_login = int(str(mt5_login).strip())
            cur_acc = mt5.account_info()
            cur_login = int(getattr(cur_acc, "login", 0) or 0) if cur_acc is not None else 0
            cur_server = str(getattr(cur_acc, "server", "") or "").strip().lower() if cur_acc is not None else ""
            need_login = cur_login != target_login or (bool(mt5_server) and cur_server != mt5_server.lower())
            if need_login:
                login_kwargs: Dict[str, Any] = {"password": mt5_password}
                if mt5_server:
                    login_kwargs["server"] = mt5_server
                if not mt5.login(target_login, **login_kwargs):
                    l_err = mt5.last_error()
                    return {
                        "ok": False,
                        "code": "MT5_LOGIN_FAILED",
                        "error": f"เปิด MT5 ได้แล้ว แต่ Login บัญชี #{target_login} ไม่สำเร็จ (ตรวจสอบ Login/Password/Server): {l_err}",
                    }

    if hub_guard:
        acc_err = _hub_account_error(mt5, payload)
        if acc_err:
            return acc_err

    try:
        if read_only:
            ti_ro = mt5.terminal_info()
            trade_allowed = bool(getattr(ti_ro, "trade_allowed", False)) if ti_ro is not None else False
        else:
            trade_allowed = _enable_algo_trading_via_win32(mt5)

        if action == "ping":
            acc = mt5.account_info()
            currency = str(acc.currency) if acc and acc.currency else "USD"
            is_cent = currency.upper() == "USC"
            xau = _resolve_exness_symbol(mt5, "XAUUSD", is_cent=is_cent)
            jpy = _resolve_exness_symbol(mt5, "USDJPY", is_cent=is_cent)
            btc = _resolve_exness_symbol(mt5, "BTCUSD", is_cent=is_cent)
            return {
                "ok": True,
                "connected": True,
                "tradeAllowed": trade_allowed,
                "login": acc.login if acc else None,
                "server": acc.server if acc else "",
                "balance": float(acc.balance) if acc else 0.0,
                "equity": float(acc.equity) if acc else 0.0,
                "currency": currency,
                "isCent": is_cent,
                "symbols": {"XAUUSD": xau, "USDJPY": jpy, "BTCUSD": btc},
            }

        if action == "candles":
            acc = mt5.account_info()
            is_cent = bool(acc and str(acc.currency or "").upper() == "USC")
            base_sym = str(payload.get("symbol", "XAUUSD"))
            tf_str = str(payload.get("timeframe", "M5")).upper()
            count = max(25, min(100000, int(payload.get("count", 60))))
            tf_map = {
                "M1": mt5.TIMEFRAME_M1,
                "M5": mt5.TIMEFRAME_M5,
                "M15": mt5.TIMEFRAME_M15,
                "M30": mt5.TIMEFRAME_M30,
                "H1": mt5.TIMEFRAME_H1,
                "H4": mt5.TIMEFRAME_H4,
                "D1": mt5.TIMEFRAME_D1,
            }
            tf_val = tf_map.get(tf_str, mt5.TIMEFRAME_M5)
            sym = _resolve_exness_symbol(mt5, base_sym, is_cent=is_cent)
            if not sym:
                return {"ok": False, "code": "SYMBOL_NOT_FOUND", "error": f"ไม่พบ Symbol {base_sym}"}
            rates = mt5.copy_rates_from_pos(sym, tf_val, 0, count)
            tick = mt5.symbol_info_tick(sym)
            sym_info = mt5.symbol_info(sym)
            acc_info = mt5.account_info()
            if rates is None or len(rates) == 0:
                return {"ok": False, "code": "NO_RATES", "error": f"ไม่มีข้อมูลแท่งเทียน {sym}"}
            from datetime import datetime, timezone
            candles: List[Dict[str, Any]] = []
            for r in rates:
                o, h, l, c = float(r["open"]), float(r["high"]), float(r["low"]), float(r["close"])
                if o > 0 and h > 0 and l > 0 and c > 0 and h >= l:
                    candles.append({
                        "openTime": datetime.fromtimestamp(int(r["time"]), tz=timezone.utc).isoformat(),
                        "open": o,
                        "high": h,
                        "low": l,
                        "close": c,
                        "volume": int(r["tick_volume"]),
                    })
            live_price = float(tick.bid) if tick and tick.bid > 0 else (candles[-1]["close"] if candles else 0.0)
            # ดึงสเปคจริงของโบรคเกอร์ที่เชื่อมต่ออยู่ (Universal Multi-Broker Specs) เพื่อใช้จำลอง Backtest ให้ตรงกับโบรคเกอร์นั้นๆ (15 ธ.ค. 2026 ผู้ใช้สั่ง)
            point_val = float(getattr(sym_info, "point", 0.0) or 0.0)
            digits_val = int(getattr(sym_info, "digits", 2) or 2)
            spread_pts = int(getattr(sym_info, "spread", 0) or 0)
            live_spread = (float(tick.ask) - float(tick.bid)) if (tick and tick.ask > 0 and tick.bid > 0 and tick.ask >= tick.bid) else (spread_pts * point_val)
            broker_spec = {
                "broker": str(getattr(acc_info, "company", "") or getattr(acc_info, "server", "") or "MT5 Broker") if acc_info else "MT5 Broker",
                "server": str(getattr(acc_info, "server", "") or "") if acc_info else "",
                "currency": str(getattr(acc_info, "currency", "USD") or "USD") if acc_info else "USD",
                "leverage": int(getattr(acc_info, "leverage", 0) or 0) if acc_info else 0,
                "stopOutPct": float(getattr(acc_info, "margin_so_so", 0.0) or 0.0) if acc_info else 0.0,
                "symbol": sym,
                "digits": digits_val,
                "point": point_val,
                "spread": round(max(0.0, live_spread), digits_val + 1),
                "spreadPoints": spread_pts,
                "stopsLevel": int(getattr(sym_info, "trade_stops_level", 0) or 0) if sym_info else 0,
                "freezeLevel": int(getattr(sym_info, "trade_freeze_level", 0) or 0) if sym_info else 0,
                "contractSize": float(getattr(sym_info, "trade_contract_size", 0.0) or 0.0) if sym_info else 0.0,
                "volumeMin": float(getattr(sym_info, "volume_min", 0.01) or 0.01) if sym_info else 0.01,
                "volumeStep": float(getattr(sym_info, "volume_step", 0.01) or 0.01) if sym_info else 0.01,
                "swapLong": float(getattr(sym_info, "swap_long", 0.0) or 0.0) if sym_info else 0.0,
                "swapShort": float(getattr(sym_info, "swap_short", 0.0) or 0.0) if sym_info else 0.0,
            }
            return {"ok": True, "symbol": sym, "timeframe": tf_str, "livePrice": live_price, "candles": candles, "brokerSpec": broker_spec}

        if action == "ticks":
            # ดึงข้อมูล Tick ย้อนหลังจริงจาก Broker ที่เชื่อมต่ออยู่เพื่อใช้ Backtest แบบ Tick-by-Tick (15 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-6, RULE-17]
            acc = mt5.account_info()
            currency = str(acc.currency) if acc and acc.currency else "USD"
            broker_name = str(acc.company or acc.server or "MT5 Broker") if acc else "MT5 Broker"
            is_cent = currency.upper() == "USC"
            base_sym = str(payload.get("symbol", "XAUUSD")).upper()
            days = max(1, min(30, int(payload.get("days", 7))))
            max_ticks = max(500, min(80000, int(payload.get("maxTicks", 35000))))
            sym = _resolve_exness_symbol(mt5, base_sym, is_cent=is_cent)
            if not sym:
                return {"ok": False, "code": "SYMBOL_NOT_FOUND", "error": f"ไม่พบ Symbol {base_sym}"}
            from datetime import datetime, timedelta, timezone
            utc_to = datetime.now(timezone.utc)
            utc_from = utc_to - timedelta(days=days)
            raw_ticks = mt5.copy_ticks_range(sym, utc_from, utc_to, mt5.COPY_TICKS_ALL)
            if raw_ticks is None or len(raw_ticks) == 0:
                return {"ok": False, "code": "NO_TICKS", "broker": broker_name, "error": f"ไม่มีข้อมูล Tick ย้อนหลังของ {sym}"}
            total_raw = len(raw_ticks)
            step = max(1, total_raw // max_ticks)
            ticks_out: List[Dict[str, Any]] = []
            for idx in range(0, total_raw, step):
                tk = raw_ticks[idx]
                bid_v = float(tk["bid"])
                ask_v = float(tk["ask"])
                last_v = float(tk["last"]) if "last" in tk.dtype.names else 0.0
                if bid_v <= 0 and last_v > 0:
                    bid_v = last_v
                if ask_v <= 0:
                    ask_v = bid_v
                if bid_v > 0:
                    t_msc = int(tk["time_msc"]) if "time_msc" in tk.dtype.names and int(tk["time_msc"]) > 0 else int(tk["time"]) * 1000
                    ticks_out.append({"t": t_msc, "bid": bid_v, "ask": ask_v})
            return {
                "ok": True,
                "symbol": sym,
                "broker": broker_name,
                "rawCount": total_raw,
                "tickCount": len(ticks_out),
                "ticks": ticks_out,
            }

        if action == "market_snapshot":
            # ดึง Balance + Positions + แท่งเทียนทุกคู่เงินในคำสั่งเดียวเพื่อลดความหน่วง (1 ธ.ค. ผู้ใช้สั่ง)
            acc = mt5.account_info()
            currency = str(acc.currency) if acc and acc.currency else "USD"
            is_cent = currency.upper() == "USC"
            symbols_req = payload.get("symbols") or ["XAUUSD", "USDJPY", "EURUSD", "GBPUSD", "BTCUSD"]
            tf_str = str(payload.get("timeframe", "M5")).upper()
            count = max(25, min(350, int(payload.get("count", 300))))
            tf_map = {
                "M1": mt5.TIMEFRAME_M1,
                "M5": mt5.TIMEFRAME_M5,
                "M15": mt5.TIMEFRAME_M15,
                "M30": mt5.TIMEFRAME_M30,
                "H1": mt5.TIMEFRAME_H1,
                "H4": mt5.TIMEFRAME_H4,
                "D1": mt5.TIMEFRAME_D1,
            }
            tf_val = tf_map.get(tf_str, mt5.TIMEFRAME_M5)

            positions = mt5.positions_get() or []
            pos_items: List[Dict[str, Any]] = [{
                "ticket": int(p.ticket),
                "symbol": str(p.symbol),
                "side": "BUY" if p.type == 0 else "SELL",
                "volume": float(p.volume),
                "priceOpen": float(p.price_open),
                "sl": float(p.sl),
                "tp": float(p.tp),
                "profit": float(p.profit),
            } for p in positions]

            from datetime import datetime, timezone
            markets_out: Dict[str, Any] = {}
            for base_sym in symbols_req:
                sym = _resolve_exness_symbol(mt5, str(base_sym), is_cent=is_cent)
                if not sym:
                    continue
                rates = mt5.copy_rates_from_pos(sym, tf_val, 0, count)
                sym_info = mt5.symbol_info(sym)
                tick = mt5.symbol_info_tick(sym)
                if rates is None or len(rates) == 0:
                    continue
                c_list: List[Dict[str, Any]] = []
                for r in rates:
                    o, h, l, c = float(r["open"]), float(r["high"]), float(r["low"]), float(r["close"])
                    if o > 0 and h > 0 and l > 0 and c > 0 and h >= l:
                        c_list.append({
                            "openTime": datetime.fromtimestamp(int(r["time"]), tz=timezone.utc).isoformat(),
                            "open": o, "high": h, "low": l, "close": c,
                            "volume": int(r["tick_volume"]),
                        })
                live_p = float(tick.bid) if tick and tick.bid > 0 else (c_list[-1]["close"] if c_list else 0.0)
                broker_cap = _extract_broker_cap(sym_info, tick) if sym_info is not None else None
                # ดึงแท่งเทียน Multi-Timeframe (D1, H4, H1) ล่าสุด 10 แท่งสำหรับ Logic 4Hr+1D Follow (10 ธ.ค. 2026 ผู้ใช้สั่ง)
                mtf_candles: Dict[str, List[Dict[str, Any]]] = {}
                for mtf_name, mtf_enum in (("D1", mt5.TIMEFRAME_D1), ("H4", mt5.TIMEFRAME_H4), ("H1", mt5.TIMEFRAME_H1)):
                    m_rates = mt5.copy_rates_from_pos(sym, mtf_enum, 0, 10)
                    m_list: List[Dict[str, Any]] = []
                    if m_rates is not None and len(m_rates) > 0:
                        for mr in m_rates:
                            mo, mh, ml, mc = float(mr["open"]), float(mr["high"]), float(mr["low"]), float(mr["close"])
                            if mo > 0 and mh > 0 and ml > 0 and mc > 0 and mh >= ml:
                                m_list.append({
                                    "openTime": datetime.fromtimestamp(int(mr["time"]), tz=timezone.utc).isoformat(),
                                    "open": mo, "high": mh, "low": ml, "close": mc,
                                    "volume": int(mr["tick_volume"]),
                                })
                    mtf_candles[mtf_name] = m_list
                markets_out[str(base_sym)] = {"symbol": sym, "livePrice": live_p, "candles": c_list, "mtfCandles": mtf_candles, "brokerCap": broker_cap}

            orders = mt5.orders_get() or []
            pending_items = [_pending_order_row(o) for o in orders]

            return {
                "ok": True,
                "connected": True,
                "tradeAllowed": trade_allowed,
                "login": acc.login if acc else None,
                "server": acc.server if acc else "",
                "balance": float(acc.balance) if acc else 0.0,
                "equity": float(acc.equity) if acc else 0.0,
                "currency": currency,
                "isCent": is_cent,
                "positions": pos_items,
                "pendingOrders": pending_items,
                "markets": markets_out,
            }

        if action == "positions_get":
            positions = mt5.positions_get() or []
            items: List[Dict[str, Any]] = []
            for p in positions:
                items.append({
                    "ticket": int(p.ticket),
                    "symbol": str(p.symbol),
                    "side": "BUY" if p.type == 0 else "SELL",
                    "volume": float(p.volume),
                    "priceOpen": float(p.price_open),
                    "sl": float(p.sl),
                    "tp": float(p.tp),
                    "profit": float(p.profit),
                })
            return {"ok": True, "positions": items}

        if action == "order_manager_snapshot":
            # หน้าจัดการ Order (v2.172.0, 11 ธ.ค. 2026 ผู้ใช้สั่ง): ดึงไม้ที่เปิดอยู่ทุกไม้ (รวมไม้ที่เปิดเองนอกบอท) + ราคา Bid/Ask
            # + ระยะ SL ขั้นต่ำของ Broker ต่อ Symbol ในคำสั่งเดียว เพื่อคำนวณ SL ใหม่และแสดง P&L Realtime ได้แม่นยำ
            acc = mt5.account_info()
            positions = mt5.positions_get() or []
            sym_meta: Dict[str, Any] = {}
            pos_out: List[Dict[str, Any]] = []
            for p in positions:
                sym = str(p.symbol)
                if sym not in sym_meta:
                    s_info = mt5.symbol_info(sym)
                    s_tick = mt5.symbol_info_tick(sym)
                    cap = _extract_broker_cap(s_info, s_tick) if s_info is not None else {"digits": 2, "point": 0.01, "minStopDist": 0.0}
                    sym_meta[sym] = {
                        "bid": float(s_tick.bid) if s_tick else 0.0,
                        "ask": float(s_tick.ask) if s_tick else 0.0,
                        "digits": int(cap["digits"]),
                        "point": float(cap["point"]),
                        "minStopDist": float(cap["minStopDist"]),
                    }
                pos_out.append({
                    "ticket": int(p.ticket),
                    "symbol": sym,
                    "side": "BUY" if p.type == 0 else "SELL",
                    "volume": float(p.volume),
                    "priceOpen": float(p.price_open),
                    "priceCurrent": float(p.price_current),
                    "sl": float(p.sl),
                    "tp": float(p.tp),
                    "profit": float(p.profit),
                    "swap": float(p.swap),
                    "magic": int(p.magic),
                    "comment": str(p.comment or ""),
                    "openTime": int(p.time),
                })
            orders = mt5.orders_get() or []
            pend_out = [_pending_order_row(o) for o in orders]
            return {
                "ok": True,
                "tradeMode": int(getattr(acc, "trade_mode", -1)) if acc else -1,
                "login": acc.login if acc else None,
                "server": acc.server if acc else "",
                "balance": float(acc.balance) if acc else 0.0,
                "equity": float(acc.equity) if acc else 0.0,
                "currency": str(acc.currency) if acc and acc.currency else "USD",
                "positions": pos_out,
                "pendingOrders": pend_out,
                "symbols": sym_meta,
            }

        if action == "order_send":
            acc = mt5.account_info()
            is_cent = bool(acc and str(acc.currency or "").upper() == "USC")
            base_sym = str(payload.get("symbol", "XAUUSD"))
            side = str(payload.get("side", "BUY")).upper()
            raw_lot = float(payload.get("lot", 0.01))
            sl = float(payload.get("sl", 0.0))
            tp = float(payload.get("tp", 0.0))

            sym = _resolve_exness_symbol(mt5, base_sym, is_cent=is_cent)
            if not sym:
                return {"ok": False, "code": "SYMBOL_NOT_FOUND", "error": f"ไม่พบ Symbol {base_sym} บน MT5 (กรุณาเปิดแสดงคู่เงินใน Market Watch)"}

            sym_info = mt5.symbol_info(sym)
            vol_min = float(getattr(sym_info, "volume_min", 0.01) or 0.01)
            vol_max = float(getattr(sym_info, "volume_max", 100.0) or 100.0)
            vol_step = float(getattr(sym_info, "volume_step", 0.01) or 0.01)
            steps = max(1, round(raw_lot / vol_step))
            lot = round(min(vol_max, max(vol_min, steps * vol_step)), 2)
            if hub_guard:
                cap, cap_err = _hub_lot_cap(payload, vol_min, vol_step)
                if cap_err:
                    return cap_err
                lot = min(lot, cap)

            tick = mt5.symbol_info_tick(sym)
            if tick is None:
                return {"ok": False, "code": "NO_TICK", "error": f"ไม่มีราคาตลาดล่าสุดสำหรับ {sym}"}

            order_type = mt5.ORDER_TYPE_BUY if side == "BUY" else mt5.ORDER_TYPE_SELL
            price = float(tick.ask if side == "BUY" else tick.bid)
            # ปรับระยะ SL/TP จากราคาเข้าจริง (Ask/Bid) ให้ผ่าน trade_stops_level + trade_freeze_level + Spread ของ Exness ป้องกัน Invalid stops / ติด CAP (2 ธ.ค.)
            bcap = _extract_broker_cap(sym_info, tick)
            digits = int(bcap["digits"])
            min_stop_dist = float(bcap["minStopDist"])
            if sl > 0:
                req_sl_dist = abs(price - sl)
                eff_sl_dist = max(req_sl_dist, min_stop_dist)
                sl = round(price - eff_sl_dist if side == "BUY" else price + eff_sl_dist, digits)
            if tp > 0:
                req_tp_dist = abs(tp - price)
                eff_tp_dist = max(req_tp_dist, min_stop_dist)
                tp = round(price + eff_tp_dist if side == "BUY" else price - eff_tp_dist, digits)
            filling_modes = _get_supported_filling_modes(mt5, sym_info)
            # กรอง Order Comment ประจำบัญชี (ASCII ไม่เกิน 31 ตัวอักษรตามข้อกำหนด MT5) (29 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-6, RULE-17]
            raw_comment = str(payload.get("comment") or "").strip()
            safe_comment = "".join(ch for ch in raw_comment if 32 <= ord(ch) <= 126)[:31] or "TelmentyAI"
            request = {
                "action": mt5.TRADE_ACTION_DEAL,
                "symbol": sym,
                "volume": lot,
                "type": order_type,
                "price": price,
                "sl": sl,
                "tp": tp,
                "deviation": 30,
                "magic": 20261130,
                "comment": safe_comment,
                "type_time": mt5.ORDER_TIME_GTC,
                "type_filling": filling_modes[0],
            }
            res = None
            for fm in filling_modes:
                request["type_filling"] = fm
                res = mt5.order_send(request)
                if res is not None and res.retcode == mt5.TRADE_RETCODE_DONE:
                    break
                # ลอง Filling Mode ถัดไปอัตโนมัติเฉพาะเมื่อโบรกเกอร์ตอบ 10030 (Unsupported filling mode)
                if getattr(res, "retcode", None) != 10030:
                    break
            if res is None or res.retcode != mt5.TRADE_RETCODE_DONE:
                retcode = getattr(res, "retcode", None)
                comment = getattr(res, "comment", "Order rejected by MT5")
                if retcode == 10027:
                    comment = "MT5 ปฏิเสธออเดอร์ (10027): กรุณากดเปิดปุ่ม Algo Trading (สีเขียว) ในโปรแกรม MetaTrader 5 ก่อน"
                return {
                    "ok": False,
                    "code": "ORDER_REJECTED",
                    "retcode": retcode,
                    "error": comment,
                }
            return {
                "ok": True,
                "ticket": int(res.order),
                "symbol": sym,
                "side": side,
                "lot": lot,
                "price": float(res.price or price),
                "sl": sl,
                "tp": tp,
            }

        if action == "modify_position":
            ticket = int(payload.get("ticket", 0))
            pos_list = mt5.positions_get(ticket=ticket)
            if not pos_list:
                return {"ok": False, "code": "POSITION_NOT_FOUND", "error": f"ไม่พบ Ticket #{ticket}"}
            pos = pos_list[0]
            sym_info = mt5.symbol_info(pos.symbol)
            tick = mt5.symbol_info_tick(pos.symbol)
            bcap = _extract_broker_cap(sym_info, tick)
            digits = int(bcap["digits"])
            min_dist = float(bcap["minStopDist"])

            new_sl = float(payload.get("sl", pos.sl) or pos.sl)
            new_tp = float(payload.get("tp", pos.tp) or pos.tp)
            is_buy = pos.type == 0
            cur_ref = float(tick.bid if is_buy else tick.ask) if tick else float(pos.price_current)
            # strict=True (หน้าจัดการ Order v2.172.0): ห้ามแอบเลื่อน SL ให้ต่างจากที่ผู้ใช้ยืนยันใน Modal
            # ถ้า SL ใกล้ราคาเกินระยะ Broker ให้ปฏิเสธพร้อมเหตุผลแทน (11 ธ.ค. 2026 ผู้ใช้สั่ง)
            if bool(payload.get("strict", False)) and new_sl > 0:
                too_close = (is_buy and new_sl > cur_ref - min_dist) or ((not is_buy) and new_sl < cur_ref + min_dist)
                if too_close:
                    return {
                        "ok": False,
                        "code": "SL_TOO_CLOSE",
                        "error": f"SL {round(new_sl, digits)} ใกล้ราคา {cur_ref} เกินระยะขั้นต่ำ Broker ({min_dist})",
                        "minStopDist": min_dist,
                        "refPrice": cur_ref,
                    }
            if is_buy and new_sl > cur_ref - min_dist:
                new_sl = cur_ref - min_dist
            elif (not is_buy) and new_sl < cur_ref + min_dist:
                new_sl = cur_ref + min_dist
            new_sl = round(new_sl, digits)
            new_tp = round(new_tp, digits) if new_tp > 0 else float(pos.tp)

            res = mt5.order_send({
                "action": mt5.TRADE_ACTION_SLTP,
                "position": ticket,
                "symbol": pos.symbol,
                "sl": new_sl,
                "tp": new_tp,
            })
            if res is None or res.retcode != mt5.TRADE_RETCODE_DONE:
                return {
                    "ok": False,
                    "code": "MODIFY_REJECTED",
                    "retcode": getattr(res, "retcode", None),
                    "error": getattr(res, "comment", "Modify SL/TP rejected"),
                }
            return {"ok": True, "ticket": ticket, "sl": new_sl, "tp": new_tp}

        if action == "send_pending_order":
            base_sym = str(payload.get("symbol", "XAUUSD"))
            order_kind = str(payload.get("orderType", "BUY_LIMIT")).upper()
            lot = float(payload.get("lot", 0.01))
            req_price = float(payload.get("price", 0) or 0)
            sl = float(payload.get("sl", 0) or 0)
            tp = float(payload.get("tp", 0) or 0)

            acc = mt5.account_info()
            is_cent = bool(acc and str(acc.currency).upper() == "USC")
            sym = _resolve_exness_symbol(mt5, base_sym, is_cent=is_cent)
            if not sym:
                return {"ok": False, "code": "SYMBOL_NOT_FOUND", "error": f"ไม่พบ Symbol {base_sym}"}
            mt5.symbol_select(sym, True)
            sym_info = mt5.symbol_info(sym)
            tick = mt5.symbol_info_tick(sym)
            if not sym_info or not tick:
                return {"ok": False, "code": "NO_TICK", "error": f"ไม่มีราคา Bid/Ask สำหรับ {sym}"}

            if hub_guard:
                cap, cap_err = _hub_lot_cap(payload, float(getattr(sym_info, "volume_min", 0.01) or 0.01), float(getattr(sym_info, "volume_step", 0.01) or 0.01))
                if cap_err:
                    return cap_err
                lot = min(lot, cap)

            bcap = _extract_broker_cap(sym_info, tick)
            digits = int(bcap["digits"])
            min_dist = float(bcap["minStopDist"])

            type_map = {
                "BUY_LIMIT": mt5.ORDER_TYPE_BUY_LIMIT,
                "SELL_LIMIT": mt5.ORDER_TYPE_SELL_LIMIT,
                "BUY_STOP": mt5.ORDER_TYPE_BUY_STOP,
                "SELL_STOP": mt5.ORDER_TYPE_SELL_STOP,
            }
            mt5_order_type = type_map.get(order_kind, mt5.ORDER_TYPE_BUY_LIMIT)
            is_buy = order_kind.startswith("BUY")
            ref_price = float(tick.ask if is_buy else tick.bid)
            if req_price <= 0:
                req_price = ref_price

            # ปรับราคา Pending Entry ให้อยู่นอกระยะ Broker Cap เสมอ (2 ธ.ค. ผู้ใช้สั่ง)
            if order_kind == "BUY_LIMIT":
                entry_price = min(req_price, ref_price - min_dist)
            elif order_kind == "BUY_STOP":
                entry_price = max(req_price, ref_price + min_dist)
            elif order_kind == "SELL_LIMIT":
                entry_price = max(req_price, ref_price + min_dist)
            else:  # SELL_STOP
                entry_price = min(req_price, ref_price - min_dist)
            entry_price = round(entry_price, digits)

            if sl > 0:
                eff_sl = max(abs(entry_price - sl), min_dist)
                sl = round(entry_price - eff_sl if is_buy else entry_price + eff_sl, digits)
            if tp > 0:
                eff_tp = max(abs(tp - entry_price), min_dist)
                tp = round(entry_price + eff_tp if is_buy else entry_price - eff_tp, digits)

            res = mt5.order_send({
                "action": mt5.TRADE_ACTION_PENDING,
                "symbol": sym,
                "volume": lot,
                "type": mt5_order_type,
                "price": entry_price,
                "sl": sl,
                "tp": tp,
                "deviation": 30,
                "magic": 20261130,
                "comment": "".join(ch for ch in str(payload.get("comment") or "").strip() if 32 <= ord(ch) <= 126)[:31] or "TelmentyAI_Pending",
                "type_time": mt5.ORDER_TIME_GTC,
                "type_filling": mt5.ORDER_FILLING_RETURN,
            })
            if res is None or res.retcode not in (mt5.TRADE_RETCODE_DONE, mt5.TRADE_RETCODE_PLACED):
                return {
                    "ok": False,
                    "code": "PENDING_REJECTED",
                    "retcode": getattr(res, "retcode", None),
                    "error": getattr(res, "comment", "Pending order rejected"),
                }
            return {"ok": True, "ticket": int(res.order), "symbol": sym, "orderType": order_kind, "price": entry_price, "sl": sl, "tp": tp}

        if action == "cancel_pending_order":
            ticket = int(payload.get("ticket", 0))
            res = mt5.order_send({"action": mt5.TRADE_ACTION_REMOVE, "order": ticket})
            if res is None or res.retcode != mt5.TRADE_RETCODE_DONE:
                return {"ok": False, "code": "CANCEL_REJECTED", "error": getattr(res, "comment", "Cancel pending rejected")}
            return {"ok": True, "ticket": ticket}

        if action == "modify_pending_order":
            # เลื่อนราคา Pending Order (SELL_STOP / BUY_STOP) แบบ In-Place ผ่าน TRADE_ACTION_MODIFY โดยไม่ลบ Ticket เดิม (15 ธ.ค. 2026 ผู้ใช้สั่ง)
            ticket = int(payload.get("ticket", 0))
            req_price = float(payload.get("price", 0) or 0)
            req_sl = float(payload.get("sl", 0) or 0)
            req_tp = float(payload.get("tp", 0) or 0)
            orders = mt5.orders_get(ticket=ticket)
            if not orders:
                return {"ok": False, "code": "PENDING_NOT_FOUND", "error": f"ไม่พบ Pending Ticket #{ticket}"}
            ord_obj = orders[0]
            sym = ord_obj.symbol
            sym_info = mt5.symbol_info(sym)
            tick = mt5.symbol_info_tick(sym)
            if not sym_info or not tick:
                return {"ok": False, "code": "NO_TICK", "error": f"ไม่มีราคา Bid/Ask สำหรับ {sym}"}

            bcap = _extract_broker_cap(sym_info, tick)
            digits = int(bcap["digits"])
            min_dist = float(bcap["minStopDist"])

            otype = int(ord_obj.type)
            is_buy = otype in (mt5.ORDER_TYPE_BUY_LIMIT, mt5.ORDER_TYPE_BUY_STOP)
            ref_price = float(tick.ask if is_buy else tick.bid)
            if req_price <= 0:
                req_price = float(ord_obj.price_open)

            if otype == mt5.ORDER_TYPE_BUY_LIMIT:
                entry_price = min(req_price, ref_price - min_dist)
            elif otype == mt5.ORDER_TYPE_BUY_STOP:
                entry_price = max(req_price, ref_price + min_dist)
            elif otype == mt5.ORDER_TYPE_SELL_LIMIT:
                entry_price = max(req_price, ref_price + min_dist)
            else:  # ORDER_TYPE_SELL_STOP
                entry_price = min(req_price, ref_price - min_dist)
            entry_price = round(entry_price, digits)

            sl = req_sl
            tp = req_tp
            if sl > 0:
                eff_sl = max(abs(entry_price - sl), min_dist)
                sl = round(entry_price - eff_sl if is_buy else entry_price + eff_sl, digits)
            if tp > 0:
                eff_tp = max(abs(tp - entry_price), min_dist)
                tp = round(entry_price + eff_tp if is_buy else entry_price - eff_tp, digits)

            res = mt5.order_send({
                "action": mt5.TRADE_ACTION_MODIFY,
                "order": ticket,
                "symbol": sym,
                "price": entry_price,
                "sl": sl,
                "tp": tp,
                "type_time": int(getattr(ord_obj, "type_time", mt5.ORDER_TIME_GTC)),
                "expiration": int(getattr(ord_obj, "time_expiration", 0)),
            })
            if res is None or res.retcode not in (mt5.TRADE_RETCODE_DONE, mt5.TRADE_RETCODE_NO_CHANGES):
                return {
                    "ok": False,
                    "code": "MODIFY_PENDING_REJECTED",
                    "retcode": getattr(res, "retcode", None),
                    "error": getattr(res, "comment", "Modify pending order rejected"),
                }
            return {"ok": True, "ticket": ticket, "symbol": sym, "price": entry_price, "sl": sl, "tp": tp}

        if action == "close_position":
            ticket = int(payload.get("ticket", 0))
            pos_list = mt5.positions_get(ticket=ticket)
            if not pos_list:
                return {"ok": False, "code": "POSITION_NOT_FOUND", "error": f"ไม่พบ Ticket #{ticket}"}
            pos = pos_list[0]
            tick = mt5.symbol_info_tick(pos.symbol)
            if tick is None:
                return {"ok": False, "code": "CLOSE_REJECTED", "error": f"ไม่มีราคาของ {pos.symbol} ตอนนี้ (ตลาดอาจปิดอยู่)"}
            close_price = float(tick.bid if pos.type == 0 else tick.ask)
            res = _send_close_order(mt5, pos, ticket, close_price)
            if res is None or res.retcode != mt5.TRADE_RETCODE_DONE:
                return {"ok": False, "code": "CLOSE_REJECTED", "error": getattr(res, "comment", "Close rejected")}
            return {"ok": True, "ticket": ticket, "closePrice": float(res.price or close_price)}

        if action == "closed_deal_info":
            # ดึงประวัติ Deal ที่ปิดจริงจาก MT5 เพื่อรู้ราคาปิด, กำไร/ขาดทุนจริง และสาเหตุ (SL/TP/Stop-Out/Client) (8 ธ.ค. 2026)
            ticket = int(payload.get("ticket", 0))
            if ticket <= 0:
                return {"ok": False, "code": "INVALID_TICKET", "error": "Ticket ไม่ถูกต้อง"}
            deals = mt5.history_deals_get(position=ticket)
            if not deals:
                return {"ok": False, "code": "DEAL_NOT_FOUND", "error": f"ไม่พบประวัติปิดของ Ticket #{ticket}"}
            out_deal = None
            for d in reversed(deals):
                if getattr(d, "entry", None) in (mt5.DEAL_ENTRY_OUT, mt5.DEAL_ENTRY_INOUT, mt5.DEAL_ENTRY_OUT_BY):
                    out_deal = d
                    break
            # ไม่มี Deal ขาออก = ไม้ยังไม่ปิด (หรือประวัติยังมาไม่ถึง) ผู้เรียกต้องไม่บันทึกเป็นไม้ปิด (16 ธ.ค. 2026 ผู้ใช้สั่ง)
            is_closed = out_deal is not None
            if out_deal is None:
                out_deal = deals[-1]
            reason_code = getattr(out_deal, "reason", -1)
            reason_map = {
                getattr(mt5, "DEAL_REASON_CLIENT", 0): "CLIENT",
                getattr(mt5, "DEAL_REASON_MOBILE", 1): "MOBILE",
                getattr(mt5, "DEAL_REASON_WEB", 2): "WEB",
                getattr(mt5, "DEAL_REASON_EXPERT", 3): "EXPERT",
                getattr(mt5, "DEAL_REASON_SL", 4): "SL",
                getattr(mt5, "DEAL_REASON_TP", 5): "TP",
                getattr(mt5, "DEAL_REASON_SO", 6): "STOP_OUT",
            }
            deal_reason = reason_map.get(reason_code, f"OTHER_{reason_code}")
            net_profit = float(getattr(out_deal, "profit", 0.0)) + float(getattr(out_deal, "swap", 0.0)) + float(getattr(out_deal, "commission", 0.0))
            return {
                "ok": True,
                "closed": is_closed,
                "ticket": ticket,
                "closePrice": float(getattr(out_deal, "price", 0.0)),
                "netProfit": round(net_profit, 2),
                "dealReason": deal_reason,
                "comment": str(getattr(out_deal, "comment", "") or ""),
            }

        if action == "history_positions":
            # ดึงประวัติไม้ที่ปิดแล้วจาก MT5 เป็นราย Position (รวม profit+swap+commission ทุก Deal) เพื่อ Reconcile กับ D1 agent_trade_orders (16 ธ.ค. 2026 ผู้ใช้สั่ง)
            import datetime as _dt
            from_ts = int(payload.get("fromTs", 0))
            to_ts = int(payload.get("toTs", 0)) or int(_dt.datetime.now(_dt.timezone.utc).timestamp()) + 86400
            if from_ts <= 0:
                return {"ok": False, "code": "INVALID_RANGE", "error": "fromTs ไม่ถูกต้อง"}
            deals = mt5.history_deals_get(_dt.datetime.fromtimestamp(from_ts, _dt.timezone.utc).replace(tzinfo=None), _dt.datetime.fromtimestamp(to_ts, _dt.timezone.utc).replace(tzinfo=None))
            by_pos: dict = {}
            for d in (deals or []):
                pid = int(getattr(d, "position_id", 0) or 0)
                if pid <= 0 or getattr(d, "type", None) not in (mt5.DEAL_TYPE_BUY, mt5.DEAL_TYPE_SELL):
                    continue
                by_pos.setdefault(pid, []).append(d)
            positions = []
            for pid, ds in by_pos.items():
                ds.sort(key=lambda x: x.time_msc if hasattr(x, "time_msc") else x.time)
                ins = [x for x in ds if getattr(x, "entry", None) == mt5.DEAL_ENTRY_IN]
                outs = [x for x in ds if getattr(x, "entry", None) in (mt5.DEAL_ENTRY_OUT, mt5.DEAL_ENTRY_INOUT, mt5.DEAL_ENTRY_OUT_BY)]
                if not ins or not outs:
                    continue
                first_in, last_out = ins[0], outs[-1]
                net = sum(float(getattr(x, "profit", 0.0)) + float(getattr(x, "swap", 0.0)) + float(getattr(x, "commission", 0.0)) + float(getattr(x, "fee", 0.0) or 0.0) for x in ds)
                positions.append({
                    "ticket": pid,
                    "symbol": str(first_in.symbol),
                    "side": "BUY" if first_in.type == mt5.DEAL_TYPE_BUY else "SELL",
                    "volume": float(sum(float(x.volume) for x in ins)),
                    "openPrice": float(first_in.price),
                    "closePrice": float(last_out.price),
                    "openTime": int(first_in.time),
                    "closeTime": int(last_out.time),
                    "netProfit": round(net, 2),
                    "reason": int(getattr(last_out, "reason", -1)),
                    # ใช้แยกไม้ที่ EA เปิดออกจากไม้เปิดมือ (DEAL_REASON_EXPERT = 3)
                    "openReason": int(getattr(first_in, "reason", -1)),
                    "magic": int(getattr(first_in, "magic", 0) or 0),
                    "comment": str(getattr(first_in, "comment", "") or ""),
                })
            positions.sort(key=lambda p: p["closeTime"])
            # เวลาใน MT5 เป็นเวลา Server ของโบรกเกอร์ หาส่วนต่างจาก UTC จากราคาล่าสุด (ราคาเก่าเกิน 2 นาทีถือว่าหาไม่ได้)
            offset_sec = None
            offset_symbol = str(payload.get("offsetSymbol") or "")
            tick = mt5.symbol_info_tick(offset_symbol) if offset_symbol else None
            if tick and getattr(tick, "time", 0):
                diff = int(tick.time) - int(_dt.datetime.now(_dt.timezone.utc).timestamp())
                rounded = int(round(diff / 1800.0)) * 1800
                if abs(diff - rounded) < 120 and abs(rounded) <= 14 * 3600:
                    offset_sec = rounded
            return {"ok": True, "positions": positions, "count": len(positions), "serverOffsetSec": offset_sec}

        if action == "daily_pnl":
            # ดึงสรุปผลกำไรขาดทุนรายวันจาก MT5 Deal History จริง (รวม profit+swap+commission+fee) ย้อนหลัง N วัน
            # เพื่อซิงค์ขึ้นตาราง D1 agent_mt5_daily_pnl แสดงบนปฏิทิน P&L Calendar (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-6, RULE-17, RULE-25]
            import datetime as _dt
            days_back = max(1, min(180, int(payload.get("daysBack", 90) or 90)))
            now_utc = _dt.datetime.now(_dt.timezone.utc)
            from_dt = (now_utc - _dt.timedelta(days=days_back)).replace(tzinfo=None)
            to_dt = (now_utc + _dt.timedelta(days=1)).replace(tzinfo=None)
            acc = mt5.account_info()
            mt5_login = str(getattr(acc, "login", "") or "")
            mt5_server = str(getattr(acc, "server", "") or "")
            currency = str(getattr(acc, "currency", "USD") or "USD")
            deals = mt5.history_deals_get(from_dt, to_dt)
            by_pos: dict = {}
            for d in (deals or []):
                pid = int(getattr(d, "position_id", 0) or 0)
                if pid <= 0 or getattr(d, "type", None) not in (mt5.DEAL_TYPE_BUY, mt5.DEAL_TYPE_SELL):
                    continue
                by_pos.setdefault(pid, []).append(d)
            ict_tz = _dt.timezone(_dt.timedelta(hours=7))
            day_map: dict = {}
            for pid, ds in by_pos.items():
                ds.sort(key=lambda x: x.time_msc if hasattr(x, "time_msc") else x.time)
                outs = [x for x in ds if getattr(x, "entry", None) in (mt5.DEAL_ENTRY_OUT, mt5.DEAL_ENTRY_INOUT, mt5.DEAL_ENTRY_OUT_BY)]
                if not outs:
                    continue
                last_out = outs[-1]
                close_ts = int(getattr(last_out, "time", 0) or 0)
                if close_ts <= 0:
                    continue
                date_key = _dt.datetime.fromtimestamp(close_ts, tz=_dt.timezone.utc).astimezone(ict_tz).strftime("%Y-%m-%d")
                net = sum(
                    float(getattr(x, "profit", 0.0))
                    + float(getattr(x, "swap", 0.0))
                    + float(getattr(x, "commission", 0.0))
                    + float(getattr(x, "fee", 0.0) or 0.0)
                    for x in ds
                )
                sym = str(getattr(last_out, "symbol", "OTHER") or "OTHER").upper()
                b = day_map.setdefault(date_key, {"date": date_key, "netPnl": 0.0, "trades": 0, "wins": 0, "losses": 0, "markets": {}})
                b["netPnl"] += net
                b["trades"] += 1
                if net >= 0:
                    b["wins"] += 1
                else:
                    b["losses"] += 1
                m = b["markets"].setdefault(sym, {"marketId": sym, "netPnlUsd": 0.0, "trades": 0})
                m["netPnlUsd"] += net
                m["trades"] += 1
            result_days = []
            for date_key in sorted(day_map.keys()):
                b = day_map[date_key]
                mkts = sorted(
                    [{"marketId": m["marketId"], "netPnlUsd": round(m["netPnlUsd"], 2), "trades": m["trades"]} for m in b["markets"].values()],
                    key=lambda x: abs(x["netPnlUsd"]),
                    reverse=True,
                )
                result_days.append({
                    "date": date_key,
                    "netPnl": round(b["netPnl"], 2),
                    "trades": b["trades"],
                    "wins": b["wins"],
                    "losses": b["losses"],
                    "markets": mkts,
                })
            return {
                "ok": True,
                "mt5Login": mt5_login,
                "mt5Server": mt5_server,
                "currency": currency,
                "days": result_days,
            }

        return {"ok": False, "code": "UNKNOWN_ACTION", "error": f"ไม่รู้จักคำสั่ง: {action}"}
    finally:
        if not keep_alive:
            mt5.shutdown()


def main() -> None:
    _ensure_utf8_stdio()
    if "--daemon" in sys.argv:
        _start_continuous_mt5_hider(1.5)
        for line in sys.stdin:
            raw_line = line.strip()
            if not raw_line:
                continue
            try:
                payload = json.loads(raw_line)
                result = handle_command(payload, keep_alive=True)
            except Exception as exc:
                result = {"ok": False, "code": "DAEMON_ERROR", "error": str(exc)}
            print(json.dumps(result, ensure_ascii=False), flush=True)
        try:
            import MetaTrader5 as mt5  # type: ignore
            mt5.shutdown()
        except Exception:
            pass
        return

    raw = sys.stdin.read().strip() or "{}"
    try:
        payload_one: Dict[str, Any] = json.loads(raw)
    except json.JSONDecodeError as exc:
        print(json.dumps({"ok": False, "code": "INVALID_JSON", "error": str(exc)}, ensure_ascii=False))
        return
    result = handle_command(payload_one, keep_alive=False)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
