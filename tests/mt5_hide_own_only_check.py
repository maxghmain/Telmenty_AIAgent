"""v2.237.0: รัน _hide_mt5_windows ตัวจริงกับ user32 ปลอม ไม่มีหน้าต่างจริงถูกแตะ (17 ธ.ค. 2026 ผู้ใช้สั่ง)"""
import ctypes
import json
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "electron"))
import mt5Bridge as b  # noqa: E402

EXNESS = r"C:\Program Files\MetaTrader 5 EXNESS\terminal64.exe"
XM = r"C:\Program Files\XM Global MT5\terminal64.exe"
T0 = 134000000000000000


class FakeUser32:
    """หน้าต่าง: hwnd -> (pid, class, title)"""

    def __init__(self, windows):
        self.windows = windows
        self.hidden = []

    def EnumWindows(self, callback, _lparam):
        for hwnd in self.windows:
            callback(hwnd, 0)
        return True

    def IsWindowVisible(self, _hwnd):
        return True

    def GetWindowThreadProcessId(self, hwnd, ref):
        ref._obj.value = self.windows[hwnd][0]
        return 1

    def GetClassNameW(self, hwnd, buf, _n):
        buf.value = self.windows[hwnd][1]

    def GetWindowTextW(self, hwnd, buf, _n):
        buf.value = self.windows[hwnd][2]

    def ShowWindow(self, hwnd, _cmd):
        self.hidden.append(hwnd)

    def SetWindowPos(self, *_args):
        return True


class HideOwnOnly(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        env = mock.patch.dict(os.environ, {"USERPROFILE": self.tmp.name})
        env.start()
        self.addCleanup(env.stop)
        self.owned_dir = os.path.join(self.tmp.name, ".telmenty", "trading", "mt5-owned")
        os.makedirs(self.owned_dir)

    def record(self, pid, exe, created):
        with open(os.path.join(self.owned_dir, f"{pid}.json"), "w", encoding="utf-8") as fh:
            json.dump({"exe": exe, "created": str(created)}, fh)

    def hidden(self, procs, windows):
        user32 = FakeUser32(windows)
        with mock.patch("ctypes.windll", SimpleNamespace(user32=user32)), \
             mock.patch.object(b, "_get_mt5_pids", return_value=set(procs)), \
             mock.patch.object(b, "_get_process_exe_path", side_effect=lambda p: procs[p][0]), \
             mock.patch.object(b, "_process_created", side_effect=lambda p: procs[p][1], create=True):
            b._hide_mt5_windows()
        return user32.hidden

    def test_user_opened_mt5_stays_visible(self):
        self.assertEqual(self.hidden({11: (EXNESS, T0)}, {1: (11, "MetaQuotes::MetaTrader::5.00", "Exness MetaTrader 5")}), [])

    def test_other_programs_with_metatrader_in_the_title_stay_visible(self):
        self.assertEqual(self.hidden({}, {1: (99, "Chrome_WidgetWin_1", "MetaTrader 5 tutorial - Google Chrome")}), [])

    def test_recorded_terminal_is_hidden_and_its_neighbour_is_not(self):
        self.record(21, EXNESS, T0)
        procs = {21: (EXNESS, T0 + 5), 22: (EXNESS, T0)}
        windows = {1: (21, "MetaQuotes::MetaTrader::5.00", "a"), 2: (22, "MetaQuotes::MetaTrader::5.00", "b")}
        self.assertEqual(self.hidden(procs, windows), [1])

    def test_reused_pid_is_not_hidden(self):
        self.record(31, EXNESS, T0)
        self.assertEqual(self.hidden({31: (EXNESS, T0 + 600_000_000)}, {1: (31, "x", "x")}), [])
        self.assertEqual(self.hidden({31: (XM, T0)}, {1: (31, "x", "x")}), [])

    def test_trading_page_terminal_is_hidden(self):
        exe = os.path.join(self.tmp.name, ".telmenty", "trading", "profiles", "prof_a", "mt5", "terminal64.exe")
        self.assertEqual(self.hidden({41: (exe, T0)}, {1: (41, "x", "x")}), [1])

    def test_terminal_appearing_during_initialize_is_hidden_only_while_launching(self):
        procs = {51: (EXNESS, T0), 52: (EXNESS, T0)}
        windows = {1: (51, "x", "x"), 2: (52, "x", "x")}
        with mock.patch.object(b, "_pending_launch", (b._norm_win_path(EXNESS), frozenset({51})), create=True):
            self.assertEqual(self.hidden(procs, windows), [2])
        self.assertEqual(self.hidden(procs, windows), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
