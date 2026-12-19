/**
 * ============================================================================
 * View Layer: MT5-Style Interactive Backtest Replay & HTML Report (v2.177.0)
 * (src/views/backtestPlayerView.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   - ให้ผู้ใช้เล่น Replay กราฟย้อนหลังเหมือน MT5 Strategy Tester (Play / Pause / Step / Speed / Scrubber)
 *   - เห็นจุดเปิด Order (▲ BUY / ▼ SELL), จุดปิด Order (✕), เส้นเชื่อมกำไร-ขาดทุน และคลิกที่แถว Order เพื่อกระโดดไปดูจุดนั้นบนกราฟได้ทันที
 *   - ส่งออกเป็นเอกสาร HTML Strategy Tester Report สวยงาม (หรือ CSV) เพื่อนำไปให้ผู้อื่นตรวจสอบได้
 * (14 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-4, RULE-9, RULE-20]
 */
import { renderBacktestReplayChart } from '../services/tradingChart.js';

const MARKET_DECIMALS = {
  XAUUSD: 2,
  BTCUSD: 2,
  USDJPY: 3,
  EURUSD: 5,
  GBPUSD: 5,
  AUDUSD: 5,
  ETHUSD: 2,
  SOLUSD: 3
};

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

export function createBacktestPlayerController({ api, showToast }) {
  let activeTimer = null;
  let currentReport = null;
  let selectedMarket = 'XAUUSD';
  let tradeFilter = 'ALL'; // ALL | WIN | LOSS
  let cursorIdx = 0;
  let tickCursorIdx = 0; // ดัชนี Tick ภายในแท่งปัจจุบัน เพื่อให้กราฟค่อยๆ ขยับทีละ Tick เหมือนของจริง (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  let windowSize = 54; // ยืด-หดกราฟ (15..240 แท่ง) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  let speedMs = 180;
  let selectedTrade = null;
  let cleanupDragListeners = null;

  function stopPlayback() {
    if (activeTimer) {
      clearInterval(activeTimer);
      activeTimer = null;
    }
  }

  function getMarketTrades(report, marketId) {
    if (Array.isArray(report?.tradesByMarket?.[marketId])) {
      return report.tradesByMarket[marketId];
    }
    const fallback = Array.isArray(report?.exportTrades)
      ? report.exportTrades
      : (Array.isArray(report?.recentTrades) ? report.recentTrades : []);
    return fallback.filter((t) => t.marketId === marketId);
  }

  /** สถานะระหว่างรัน / ข้อความเมื่อ Backtest ล้มเหลว (17 ธ.ค. 2026 ผู้ใช้สั่ง) */
  function renderStatus(box, status = {}) {
    if (!box) return;
    stopPlayback();
    box.classList.remove('hidden');
    box.textContent = '';
    const line = document.createElement('div');
    line.style.fontSize = '12px';
    if (status.error) {
      line.style.color = '#f87171';
      line.textContent = `⚠️ Backtest ไม่สำเร็จ / Backtest failed: ${status.error}`;
      box.appendChild(line);
      return;
    }
    const pct = status.total > 0 ? Math.min(100, Math.round((status.done / status.total) * 100)) : 0;
    line.textContent = status.phase === 'LOAD'
      ? `⏳ กำลังดึงราคาย้อนหลัง / Loading prices${status.marketId ? ` • ${status.marketId}` : ''}...`
      : `⏳ กำลังจำลองการเทรด / Simulating... ${pct}%`;
    const bar = document.createElement('progress');
    bar.max = 100;
    if (status.phase !== 'LOAD') bar.value = pct;
    bar.style.cssText = 'width:100%; height:6px; margin-top:6px;';
    box.append(line, bar);
  }

  function renderPanel(box, report) {
    if (!box || !report?.ok) return;
    stopPlayback();
    if (cleanupDragListeners) {
      cleanupDragListeners();
      cleanupDragListeners = null;
    }
    currentReport = report;
    const markets = Object.keys(report.candlesByMarket || {}).filter((m) => (report.candlesByMarket[m] || []).length >= 3);
    if (markets.length > 0 && !markets.includes(selectedMarket)) {
      selectedMarket = markets[0];
    }
    const pnlColor = Number(report.netPnlUsd) >= 0 ? '#34d399' : '#f87171';
    const perMarketEntries = Object.entries(report.perMarketStats || {});

    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="inline-row" style="justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <strong>Strategy Tester (${esc(report.strategyMode || 'M1_ENGULF_BOUNCE')} • ${Number(report.days || 7)}D • ${esc(report.timeframe || 'M1')})</strong>
        <div class="inline-row" style="gap:6px; align-items:center;">
          <strong style="color:${pnlColor}">${Number(report.netPnlUsd) >= 0 ? '+' : ''}$${Number(report.netPnlUsd || 0).toFixed(2)}</strong>
          <button type="button" class="icon-btn btn-xs btn-primary" id="bt-open-html-report" data-tip="เปิดดูเอกสาร Report แบบเต็มหน้าจอทันที (HTML Strategy Tester Report)">
            <span>📄 เปิด Report</span>
          </button>
          <button type="button" class="icon-btn btn-xs" id="bt-export-html" data-tip="บันทึกเอกสารรายงาน Backtest (HTML)">
            <span>Save HTML</span>
          </button>
          <button type="button" class="icon-btn btn-xs" id="bt-export-csv" data-tip="Export ผล Backtest เป็น CSV (Excel)">
            <span>CSV</span>
          </button>
        </div>
      </div>
      <div class="muted" style="font-size:12px; margin-top:4px;">เทรด ${Number(report.totalTrades || 0)} ไม้ • Winrate ${Number(report.winRate || 0)}% (<span style="color:#34d399;">${Number(report.wins || 0)} กำไร</span> / <span style="color:#f87171;">${Number(report.losses || 0)} ขาดทุน</span>) • PF ${Number(report.profitFactor || 0)} • MaxDD ${Number(report.maxDrawdownPct || 0)}%</div>
      <div class="muted" style="font-size:11px; margin-top:2px;">💼 ทุนตั้งต้น $${Number(report.startBalance || 0).toLocaleString()} → คงเหลือ $${Number(report.endBalance || 0).toLocaleString()} • ⚡ Leverage 1:${Number(report.backtestLeverage || 500)} • 📦 BT Lot ${Number(report.backtestLot || 0.01).toFixed(2)} • 🛡️ Max Margin $${Number(report.maxMarginUsed || 0).toFixed(2)}${Number(report.marginRejectedCount || 0) > 0 ? ` • <span style="color:#fbbf24;">Margin ไม่พอ ${Number(report.marginRejectedCount)} ครั้ง</span>` : ''}${Number(report.stopOutCount || 0) > 0 ? ` • <span style="color:#f87171; font-weight:700;">Stop-Out ${Number(report.stopOutCount)} ครั้ง</span>` : ''}</div>
      ${report.riskMetrics ? `<div class="muted" style="font-size:11px; margin-top:2px;">📊 Risk MT5: MaxDD <span style="color:#f87171; font-weight:600;">-$${Number(report.riskMetrics.maxDrawdownUsd || 0).toFixed(2)} (${Number(report.riskMetrics.maxDrawdownPct || report.maxDrawdownPct || 0).toFixed(2)}%)</span> • Sharpe ${Number(report.riskMetrics.sharpeRatio || 0).toFixed(2)} • Recovery ${Number(report.riskMetrics.recoveryFactor || 0).toFixed(2)} • Payoff $${Number(report.riskMetrics.expectedPayoff || 0).toFixed(2)}/ไม้ • Consec ${Number(report.riskMetrics.maxConsecutiveWins || 0)}W/${Number(report.riskMetrics.maxConsecutiveLosses || 0)}L</div>` : ''}
      ${report.approximate ? '<div style="font-size:11px; margin-top:4px; color:#fbbf24;" data-tip="กลยุทธ์จริงใช้แท่ง M1 ช่วงที่ยาวกว่า 7 วันต้องใช้แท่งที่ใหญ่กว่า ผลจึงคลาดเคลื่อนได้มาก">≈ ผลโดยประมาณ / Approximate (ใช้แท่งใหญ่กว่า M1)</div>' : ''}
      <div class="muted" style="font-size:11px; margin-top:2px;" data-tip="ไม่ได้จำลอง: การพักช่วงข่าวแดง, การกักกันชั่วคราวของสมอง AI ณ เวลานั้น และคำตอบของ Cloud AI">ℹ️ ไม่รวมการพักช่วงข่าวแดง / News blackout not simulated</div>
      <div id="bt-market-pills" class="inline-row" style="gap:6px; flex-wrap:wrap; margin-top:6px;">
        ${perMarketEntries.map(([m, s]) => {
          const mp = Number(s?.pnlUsd || 0);
          const col = mp >= 0 ? '#34d399' : '#f87171';
          const isAct = m === selectedMarket;
          return `<button type="button" class="icon-btn btn-xs bt-mkt-pill" data-market="${esc(m)}" style="border-color:${isAct ? '#38bdf8' : 'rgba(148,163,184,0.25)'}; background:${isAct ? 'rgba(56,189,248,0.16)' : 'transparent'};">
            <strong>${esc(m)}</strong> <span style="color:${col}; font-weight:700;">${mp >= 0 ? '+' : ''}$${mp.toFixed(2)}</span> <span class="muted">(${Number(s?.wins || 0)}W/${Number(s?.losses || 0)}L)</span>
          </button>`;
        }).join('')}
      </div>
      <div class="inline-row" style="gap:6px; align-items:center; flex-wrap:wrap; margin-top:8px;">
        <select id="bt-replay-market" style="padding:3px 6px;" data-tip="เลือกคู่เงินสำหรับ Replay กราฟ">
          ${markets.map((m) => `<option value="${esc(m)}" ${m === selectedMarket ? 'selected' : ''}>${esc(m)}</option>`).join('')}
        </select>
        <button type="button" class="icon-btn btn-xs" id="bt-play-btn" data-tip="เล่น / หยุด Replay กราฟทีละแท่ง">▶ Play</button>
        <button type="button" class="icon-btn btn-xs" id="bt-step-btn" data-tip="ขยับทีละ 1 แท่ง">+1</button>
        <button type="button" class="icon-btn btn-xs" id="bt-reset-btn" data-tip="ย้อนกลับไปจุดเริ่มต้น">⏮</button>
        <select id="bt-speed-sel" style="padding:3px 6px;" data-tip="ความเร็ว Replay">
          <option value="320">1x</option>
          <option value="180" selected>5x</option>
          <option value="60">15x</option>
          <option value="20">30x</option>
        </select>
        <select id="bt-trade-filter" style="padding:3px 6px;" data-tip="กรองดูเฉพาะไม้กำไรหรือขาดทุน">
          <option value="ALL">ทุกออเดอร์</option>
          <option value="WIN">เฉพาะกำไร (+$)</option>
          <option value="LOSS">เฉพาะขาดทุน (-$)</option>
        </select>
        <button type="button" class="icon-btn btn-xs" id="bt-zoom-in" data-tip="ขยายกราฟเข้า (Zoom In — ดูแท่งชัดขึ้น)">🔍+</button>
        <button type="button" class="icon-btn btn-xs" id="bt-zoom-out" data-tip="ย่อกราฟออก (Zoom Out — เห็นภาพรวมกว้างขึ้น)">🔍-</button>
        <button type="button" class="icon-btn btn-xs" id="bt-zoom-reset" data-tip="รีเซ็ตระยะซูมกราฟ">1:1</button>
        <input type="range" id="bt-scrubber" min="3" max="10" value="10" style="flex:1; min-width:120px;" data-tip="ลากเพื่อดูจุดเปิด-ปิด Order บนกราฟ" />
      </div>
      <div class="muted" id="bt-tick-source-info" style="font-size:11px; margin-top:4px;">💡 เลื่อนลูกกลิ้งเมาส์บนกราฟเพื่อยืด-หด (Zoom) หรือคลิกลากซ้าย-ขวาเพื่อเลื่อนดูกราฟ</div>
      <canvas id="bt-replay-canvas" width="720" height="270" style="width:100%; height:auto; margin-top:6px; border-radius:8px; border:1px solid rgba(148,163,184,0.2); cursor:grab;"></canvas>
      <div style="max-height:190px; overflow:auto; margin-top:8px; border:1px solid rgba(148,163,184,0.16); border-radius:8px;">
        <table style="width:100%; border-collapse:collapse; font-size:11px;">
          <thead><tr style="background:rgba(15,23,42,0.6);">
            <th style="padding:4px 6px; text-align:left;">#</th>
            <th style="padding:4px 6px; text-align:left;">เวลาเข้า</th>
            <th style="padding:4px 6px; text-align:left;">Side</th>
            <th style="padding:4px 6px; text-align:right;">Entry</th>
            <th style="padding:4px 6px; text-align:right;">Exit</th>
            <th style="padding:4px 6px; text-align:right;">PnL ($)</th>
            <th style="padding:4px 6px; text-align:left;">ผลลัพธ์ / เหตุผล</th>
          </tr></thead>
          <tbody id="bt-trades-tbody"></tbody>
        </table>
      </div>
    `;

    const canvas = box.querySelector('#bt-replay-canvas');
    const scrubber = box.querySelector('#bt-scrubber');
    const marketSel = box.querySelector('#bt-replay-market');
    const filterSel = box.querySelector('#bt-trade-filter');
    const playBtn = box.querySelector('#bt-play-btn');
    const stepBtn = box.querySelector('#bt-step-btn');
    const resetBtn = box.querySelector('#bt-reset-btn');
    const speedSel = box.querySelector('#bt-speed-sel');
    const tbody = box.querySelector('#bt-trades-tbody');
    let visibleTableTrades = [];

    const renderMarketTable = () => {
      if (!tbody) return;
      const mTrades = getMarketTrades(currentReport, selectedMarket);
      const filtered = mTrades.filter((t) => {
        if (tradeFilter === 'WIN') return Number(t.pnlUsd || 0) >= 0;
        if (tradeFilter === 'LOSS') return Number(t.pnlUsd || 0) < 0;
        return true;
      });
      visibleTableTrades = filtered.slice(-120).reverse();
      if (visibleTableTrades.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="muted" style="padding:10px; text-align:center;">ไม่มีรายการเทรดในเงื่อนไขที่เลือก</td></tr>';
        return;
      }
      tbody.innerHTML = visibleTableTrades.map((t, idx) => {
        const pnl = Number(t.pnlUsd || 0);
        const isWin = pnl >= 0;
        const isSel = selectedTrade === t;
        const tStr = String(t.openedAt || '').replace('T', ' ').slice(5, 16);
        return `
          <tr data-row-idx="${idx}" style="cursor:pointer; border-top:1px solid rgba(148,163,184,0.1); background:${isSel ? 'rgba(251,191,36,0.15)' : 'transparent'};" title="คลิกเพื่อกระโดดไปดูจุดเปิด-ปิด Order นี้บนกราฟ">
            <td style="padding:4px 6px;">${filtered.length - idx}</td>
            <td style="padding:4px 6px;" class="muted">${esc(tStr || '-')}</td>
            <td style="padding:4px 6px; color:${t.side === 'BUY' ? '#38bdf8' : '#fb7185'}; font-weight:700;">${t.side === 'BUY' ? '▲ BUY' : '▼ SELL'}</td>
            <td style="padding:4px 6px; text-align:right;">${esc(t.entryPrice)}</td>
            <td style="padding:4px 6px; text-align:right;">${esc(t.exitPrice)}</td>
            <td style="padding:4px 6px; text-align:right; color:${isWin ? '#34d399' : '#f87171'}; font-weight:700;">${isWin ? '+' : ''}$${pnl.toFixed(2)}</td>
            <td style="padding:4px 6px;"><span style="color:${isWin ? '#34d399' : '#f87171'}; font-weight:600;">${isWin ? 'กำไร' : 'ขาดทุน'}</span> <span class="muted">• ${esc(t.closeReason)}</span></td>
          </tr>`;
      }).join('');
    };

    const drawCurrent = () => {
      const rawCandles = currentReport?.candlesByMarket?.[selectedMarket] || [];
      const marketTrades = getMarketTrades(currentReport, selectedMarket);
      const tSrc = currentReport?.tickSourceByMarket?.[selectedMarket];
      const tickLabel = tSrc?.source === 'BROKER_MT5_TICKS'
        ? `${tSrc.broker || 'Broker'} Ticks (${Number(tSrc.tickCount || 0).toLocaleString()})`
        : `Sub-Bar Ticks (${Number(tSrc?.tickCount || rawCandles.length * 8).toLocaleString()})`;
      // จำลองแท่งเทียนปัจจุบันค่อยๆ ฟอร์มตัวทีละ Tick (Growing Candle Tick-by-Tick) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
      let displayCandles = rawCandles;
      let liveTickText = '';
      const curBar = rawCandles[cursorIdx];
      const barTicks = Array.isArray(curBar?.ticks) && curBar.ticks.length > 0 ? curBar.ticks : null;
      if (barTicks) {
        const clampedTick = Math.max(0, Math.min(barTicks.length - 1, tickCursorIdx));
        const sliceTicks = barTicks.slice(0, clampedTick + 1);
        const bids = sliceTicks.map((t) => Number(t[0]));
        const lastTk = sliceTicks[sliceTicks.length - 1];
        const formingCandle = {
          ...curBar,
          open: bids[0],
          high: Math.max(...bids),
          low: Math.min(...bids),
          close: bids[bids.length - 1]
        };
        displayCandles = rawCandles.slice(0, cursorIdx).concat([formingCandle]);
        const dec = MARKET_DECIMALS[selectedMarket] ?? 2;
        liveTickText = ` • Tick ${clampedTick + 1}/${barTicks.length} (Bid ${Number(lastTk[0]).toFixed(dec)} / Ask ${Number(lastTk[1]).toFixed(dec)})`;
      }
      const infoEl = box.querySelector('#bt-tick-source-info');
      if (infoEl) {
        infoEl.textContent = `📡 ${tickLabel}${liveTickText} • Zoom: ${windowSize} แท่ง (ลูกกลิ้ง=ซูม / ลาก=เลื่อน)`;
      }
      if (scrubber && rawCandles.length > 3) {
        scrubber.min = '3';
        scrubber.max = String(rawCandles.length - 1);
        scrubber.value = String(Math.max(3, Math.min(rawCandles.length - 1, cursorIdx)));
      }
      renderBacktestReplayChart(canvas, {
        candles: displayCandles,
        cursorIdx,
        windowSize,
        tickSourceLabel: tickLabel,
        trades: marketTrades,
        selectedTrade,
        marketId: selectedMarket,
        decimals: MARKET_DECIMALS[selectedMarket] ?? 2
      });
    };

    const initMarketCursor = (jumpToLastTrade = true) => {
      const candles = currentReport?.candlesByMarket?.[selectedMarket] || [];
      const marketTrades = getMarketTrades(currentReport, selectedMarket);
      if (jumpToLastTrade) {
        const lastReplayTrade = [...marketTrades].reverse().find((t) => Number(t.closeBarIdx) >= 3);
        cursorIdx = lastReplayTrade
          ? Math.min(candles.length - 1, Number(lastReplayTrade.closeBarIdx) + 5)
          : Math.max(3, candles.length - 1);
        selectedTrade = lastReplayTrade || null;
      } else {
        cursorIdx = Math.min(25, Math.max(3, candles.length - 1));
        selectedTrade = null;
      }
      const curBarTicks = candles[cursorIdx]?.ticks;
      tickCursorIdx = Array.isArray(curBarTicks) && curBarTicks.length > 0 ? curBarTicks.length - 1 : 0;
      box.querySelectorAll('.bt-mkt-pill').forEach((btn) => {
        const act = btn.dataset.market === selectedMarket;
        btn.style.borderColor = act ? '#38bdf8' : 'rgba(148,163,184,0.25)';
        btn.style.background = act ? 'rgba(56,189,248,0.16)' : 'transparent';
      });
      renderMarketTable();
      drawCurrent();
    };

    initMarketCursor(true);

    box.querySelector('#bt-market-pills')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.bt-mkt-pill');
      if (!btn || !btn.dataset.market) return;
      stopPlayback();
      if (playBtn) playBtn.textContent = '▶ Play';
      selectedMarket = btn.dataset.market;
      if (marketSel) marketSel.value = selectedMarket;
      initMarketCursor(true);
    });

    if (marketSel) {
      marketSel.onchange = () => {
        stopPlayback();
        if (playBtn) playBtn.textContent = '▶ Play';
        selectedMarket = marketSel.value;
        initMarketCursor(true);
      };
    }
    if (filterSel) {
      filterSel.onchange = () => {
        tradeFilter = filterSel.value || 'ALL';
        renderMarketTable();
      };
    }
    if (scrubber) {
      scrubber.oninput = () => {
        stopPlayback();
        if (playBtn) playBtn.textContent = '▶ Play';
        cursorIdx = Number(scrubber.value || 3);
        drawCurrent();
      };
    }
    if (stepBtn) {
      stepBtn.onclick = () => {
        stopPlayback();
        if (playBtn) playBtn.textContent = '▶ Play';
        const candles = currentReport?.candlesByMarket?.[selectedMarket] || [];
        const curTicks = candles[cursorIdx]?.ticks;
        if (Array.isArray(curTicks) && tickCursorIdx < curTicks.length - 1) {
          tickCursorIdx += 1;
        } else if (cursorIdx < candles.length - 1) {
          cursorIdx += 1;
          tickCursorIdx = 0;
        }
        drawCurrent();
      };
    }
    if (resetBtn) {
      resetBtn.onclick = () => {
        stopPlayback();
        if (playBtn) playBtn.textContent = '▶ Play';
        initMarketCursor(false);
      };
    }
    if (speedSel) {
      speedSel.onchange = () => {
        speedMs = Math.max(15, Number(speedSel.value || 180));
        if (activeTimer) {
          stopPlayback();
          playBtn?.click();
        }
      };
    }
    if (playBtn) {
      playBtn.onclick = () => {
        const candles = currentReport?.candlesByMarket?.[selectedMarket] || [];
        if (candles.length < 4) return;
        if (activeTimer) {
          stopPlayback();
          playBtn.textContent = '▶ Play';
          return;
        }
        if (cursorIdx >= candles.length - 1) {
          cursorIdx = Math.min(20, candles.length - 1);
          tickCursorIdx = 0;
        }
        playBtn.textContent = '⏸ Pause';
        const tickIntervalMs = Math.max(15, Math.round(speedMs / 3));
        activeTimer = setInterval(() => {
          const curTicks = candles[cursorIdx]?.ticks;
          if (Array.isArray(curTicks) && tickCursorIdx < curTicks.length - 1) {
            tickCursorIdx += 1;
            drawCurrent();
            return;
          }
          if (cursorIdx >= candles.length - 1) {
            stopPlayback();
            playBtn.textContent = '▶ Play';
            return;
          }
          cursorIdx += 1;
          tickCursorIdx = 0;
          drawCurrent();
        }, tickIntervalMs);
      };
    }

    if (tbody) {
      tbody.onclick = (e) => {
        const tr = e.target.closest('tr[data-row-idx]');
        if (!tr) return;
        const t = visibleTableTrades[Number(tr.dataset.rowIdx)];
        if (!t) return;
        stopPlayback();
        if (playBtn) playBtn.textContent = '▶ Play';
        selectedTrade = t;
        const candles = currentReport?.candlesByMarket?.[selectedMarket] || [];
        const targetIdx = Number(t.closeBarIdx) >= 3 ? Number(t.closeBarIdx) + 3 : Math.max(3, candles.length - 1);
        cursorIdx = Math.min(candles.length - 1, Math.max(3, targetIdx));
        renderMarketTable();
        drawCurrent();
      };
    }

    // ยืด-หดกราฟ (Zoom In/Out/Reset + Mouse Wheel) และลากเลื่อนซ้าย-ขวา (Drag Pan) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    box.querySelector('#bt-zoom-in')?.addEventListener('click', () => {
      windowSize = Math.max(15, Math.round(windowSize * 0.72));
      drawCurrent();
    });
    box.querySelector('#bt-zoom-out')?.addEventListener('click', () => {
      windowSize = Math.min(240, Math.round(windowSize * 1.38));
      drawCurrent();
    });
    box.querySelector('#bt-zoom-reset')?.addEventListener('click', () => {
      windowSize = 54;
      drawCurrent();
    });
    if (canvas) {
      canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        windowSize = e.deltaY < 0
          ? Math.max(15, Math.round(windowSize * 0.84))
          : Math.min(240, Math.round(windowSize * 1.2));
        drawCurrent();
      }, { passive: false });

      let dragging = false;
      let dragStartX = 0;
      let dragStartCursor = 0;
      canvas.addEventListener('mousedown', (e) => {
        dragging = true;
        dragStartX = e.clientX;
        dragStartCursor = cursorIdx;
        canvas.style.cursor = 'grabbing';
        stopPlayback();
        if (playBtn) playBtn.textContent = '▶ Play';
      });
      const onWinMouseMove = (e) => {
        if (!dragging) return;
        const candles = currentReport?.candlesByMarket?.[selectedMarket] || [];
        if (candles.length < 4) return;
        const dx = e.clientX - dragStartX;
        const barsPerPx = windowSize / Math.max(200, canvas.clientWidth || 720);
        const shift = Math.round(-dx * barsPerPx);
        cursorIdx = Math.max(3, Math.min(candles.length - 1, dragStartCursor + shift));
        drawCurrent();
      };
      const onWinMouseUp = () => {
        if (!dragging) return;
        dragging = false;
        canvas.style.cursor = 'grab';
      };
      window.addEventListener('mousemove', onWinMouseMove);
      window.addEventListener('mouseup', onWinMouseUp);
      cleanupDragListeners = () => {
        window.removeEventListener('mousemove', onWinMouseMove);
        window.removeEventListener('mouseup', onWinMouseUp);
      };
    }

    box.querySelector('#bt-open-html-report')?.addEventListener('click', async () => {
      const res = await api.exportTradingBacktest?.({ report: currentReport, format: 'html', openNow: true });
      if (res?.ok) showToast?.(`เปิดเอกสาร HTML Backtest Report แล้ว: ${res.filePath}`);
      else if (res && !res.canceled) showToast?.(res.error || 'เปิด Report ไม่สำเร็จ');
    });
    box.querySelector('#bt-export-html')?.addEventListener('click', async () => {
      const res = await api.exportTradingBacktest?.({ report: currentReport, format: 'html', openAfterSave: true });
      if (res?.ok) showToast?.(`บันทึกและเปิด HTML Backtest Report สำเร็จ: ${res.filePath}`);
      else if (res && !res.canceled) showToast?.(res.error || 'Export HTML ไม่สำเร็จ');
    });
    box.querySelector('#bt-export-csv')?.addEventListener('click', async () => {
      const res = await api.exportTradingBacktest?.({ report: currentReport, format: 'csv' });
      if (res?.ok) showToast?.(`Export CSV สำเร็จ: ${res.filePath}`);
      else if (res && !res.canceled) showToast?.(res.error || 'Export CSV ไม่สำเร็จ');
    });
  }

  return { renderStatus, renderPanel, stopPlayback };
}
