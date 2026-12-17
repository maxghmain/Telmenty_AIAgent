// คำตอบ AI ถูกแชร์ข้ามผู้ใช้ Prompt จึงต้องไม่มียอดเงินหรือจำนวนไม้ของพอร์ต (v2.242.0, 17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const main = fs.readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8');
const src = main.match(/async function askTradingAiAnalyst[\s\S]*?\r?\n}\r?\n/);

test('v2.242: analyst prompt has market data only, no balance or position counts', async () => {
  assert.ok(src, 'askTradingAiAnalyst exists');
  let sent = null;
  const ctx = {
    AbortController, setTimeout, clearTimeout,
    cloudClient: {
      getPublicState: () => ({ loggedIn: true }),
      callAiProxy: async (req) => { sent = req; return { ok: true, content: '{"aiSignal":"HOLD"}' }; }
    },
    readKeyVault: async () => [],
    isKeyPoolEligible: () => true,
    decryptSecret: () => '',
    emitCloudTelemetry: () => {}
  };
  const analysis = { marketId: 'XAUUSD', name: 'XAUUSD', price: 3684.5, zoneStatus: 'M1_SCAN_WAIT', supportLevel: 3682.01, resistanceLevel: 3686, rsi14: 45.9, atr14: 1.23 };
  const res = await vm.runInNewContext(`${src[0]}; askTradingAiAnalyst(analysis, account)`, {
    ...ctx, analysis, account: { balance: 98765.43, currency: 'USC', openPositionsCount: 7, sameMarketCount: 3 }
  });
  assert.equal(res.ok, true);
  const prompt = sent.messages[0].content;
  for (const s of ['98765', 'USC', 'Balance', 'เปิดค้างอยู่', 'ไม้,', 'พอร์ต']) assert.ok(!prompt.includes(s), `prompt must not contain ${s}`);
  // รูปแบบที่ AI Proxy ฝั่ง Server ใช้อ่านตัวเลขตลาด
  assert.match(prompt, /ราคาอยู่ที่ 3684\.5 /);
  assert.match(prompt, /อยู่โซน M1_SCAN_WAIT/);
  assert.match(prompt, /แนวรับ 3682\.01 \/ แนวต้าน 3686/);
  assert.match(prompt, /RSI14=45\.9, ATR=1\.23/);
});
