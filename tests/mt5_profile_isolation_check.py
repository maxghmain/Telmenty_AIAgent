"""ตรวจพฤติกรรมแยก MT5 ตามโปรไฟล์ของ electron/mt5Bridge.py โดย Mock ทุก Process และโมดูล MetaTrader5 (16 ธ.ค. 2026 ผู้ใช้สั่ง)"""
import os
import sys
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "electron"))
sys.dont_write_bytecode = True
import mt5Bridge as b  # noqa: E402

MAIN = r"C:\Program Files\MetaTrader 5 EXNESS\terminal64.exe"
XM = r"C:\Users\t\.telmenty\trading\profiles\prof_x\mt5\terminal64.exe"


def procs(table):
    return (
        mock.patch.object(b, "_get_mt5_pids", lambda: set(table)),
        mock.patch.object(b, "_get_process_exe_path", lambda pid: table.get(pid, "")),
    )


def fake_mt5():
    m = mock.MagicMock()
    m.terminal_info.return_value = None
    m.initialize.return_value = False
    m.last_error.return_value = (-10005, "IPC timeout")
    return m


class Isolation(unittest.TestCase):
    def use(self, table):
        for p in procs(table):
            p.start()
            self.addCleanup(p.stop)

    def test_pids_are_scoped_by_path(self):
        self.use({1: MAIN, 2: XM, 3: ""})
        self.assertEqual(b._mt5_pids_for_path(XM), {2})
        self.assertEqual(b._mt5_pids_for_path(MAIN.upper()), {1})
        self.assertEqual(b._mt5_pids_for_path(XM, include_unknown=True), {2, 3})
        self.assertEqual(b._mt5_pids_for_path(""), set())

    def test_no_launch_means_no_initialize(self):
        self.use({1: MAIN})
        m = fake_mt5()
        with mock.patch.dict(sys.modules, {"MetaTrader5": m}):
            res = b.handle_command({"action": "market_snapshot", "path": XM, "allowLaunch": False}, keep_alive=True)
        self.assertEqual(res["code"], "MT5_NOT_RUNNING")
        m.initialize.assert_not_called()

    def test_launches_own_terminal_while_other_is_running(self):
        self.use({1: MAIN})
        m = fake_mt5()
        with mock.patch.dict(sys.modules, {"MetaTrader5": m}), \
             mock.patch.object(b, "_launch_mt5_on_hidden_desktop") as launch, \
             mock.patch.object(b, "_hide_mt5_windows"), \
             mock.patch.object(b, "_start_hide_mt5_guard"), \
             mock.patch.object(b, "_kill_zombie_mt5_pids") as kill, \
             mock.patch.object(b.time, "sleep"):
            b.handle_command({"action": "ping", "path": XM}, keep_alive=True)
        launch.assert_called_once_with(XM)
        kill.assert_not_called()
        self.assertTrue(m.initialize.call_args.kwargs.get("portable"))

    def test_zombie_kill_only_touches_own_pid(self):
        self.use({1: MAIN, 2: XM})
        b._last_zombie_kill_ts = -1e9
        with mock.patch.dict(sys.modules, {"MetaTrader5": fake_mt5()}), \
             mock.patch.object(b, "_launch_mt5_on_hidden_desktop"), \
             mock.patch.object(b, "_hide_mt5_windows"), \
             mock.patch.object(b, "_kill_zombie_mt5_pids", return_value=1) as kill, \
             mock.patch.object(b.time, "sleep"):
            b.handle_command({"action": "ping", "path": XM}, keep_alive=True)
        kill.assert_called_once_with({2})

    def test_default_profile_has_no_portable_flag(self):
        self.use({1: MAIN})
        m = fake_mt5()
        with mock.patch.dict(sys.modules, {"MetaTrader5": m}), \
             mock.patch.object(b, "_hide_mt5_windows"), \
             mock.patch.object(b, "_kill_zombie_mt5_pids", return_value=0), \
             mock.patch.object(b.time, "sleep"):
            b.handle_command({"action": "ping", "path": MAIN}, keep_alive=True)
        self.assertNotIn("portable", m.initialize.call_args.kwargs)

    def test_read_only_never_toggles_algo(self):
        self.use({1: MAIN})
        m = fake_mt5()
        m.terminal_info.return_value = types.SimpleNamespace(connected=True, trade_allowed=False)
        with mock.patch.dict(sys.modules, {"MetaTrader5": m}), \
             mock.patch.object(b, "_enable_algo_trading_via_win32") as algo:
            b.handle_command({"action": "unknown_noop", "readOnly": True}, keep_alive=True)
        algo.assert_not_called()

    @unittest.skipUnless(sys.platform == "win32", "Windows only")
    def test_algo_toggle_targets_only_connected_terminal(self):
        import ctypes
        self.use({1: MAIN, 2: XM})
        m = fake_mt5()
        m.terminal_info.return_value = types.SimpleNamespace(trade_allowed=False, path=os.path.dirname(XM))
        owner = {101: 1, 202: 2}
        user32 = mock.MagicMock()

        def enum(cb, _l):
            for hwnd in owner:
                cb(hwnd, 0)
            return True

        def class_name(hwnd, buf, _n):
            buf.value = "MetaQuotes::MetaTrader::5.00"

        def pid_of(hwnd, ref):
            ref._obj.value = owner[int(hwnd)]

        user32.EnumWindows.side_effect = enum
        user32.GetClassNameW.side_effect = class_name
        user32.GetWindowThreadProcessId.side_effect = pid_of
        b._last_algo_enable_attempt_ts = -1e9
        with mock.patch.object(ctypes, "windll", types.SimpleNamespace(user32=user32)), \
             mock.patch.object(ctypes, "WINFUNCTYPE", lambda *a: (lambda f: f)), \
             mock.patch.object(b.time, "sleep"):
            b._enable_algo_trading_via_win32(m)
        self.assertEqual([c.args[0] for c in user32.PostMessageW.call_args_list], [202])


if __name__ == "__main__":
    unittest.main(verbosity=2)
