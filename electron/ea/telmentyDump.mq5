// ตัวช่วยของ Telmenty: แปะ EA ลงกราฟผ่าน Template แล้วบันทึก Template ออกมาเพื่อให้โปรแกรมอ่านรายการ Input ของ EA
// แก้ไข (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง): ใช้ ChartApplyTemplate แทนการใส่ Expert+Script ซ้อนกันใน [StartUp] ของ MT5
// แก้ไข (21 ธ.ค. 2026 หน้า Auto your trade ใช้ EA ไม่ได้): ChartApplyTemplate ล้างทุกอย่างบนกราฟที่เรียกใช้ รวมถึงสคริปต์นี้เอง
//   ทำให้สคริปต์ถูกถอดใน 2 วินาทีและจบด้วย "no expert chart" ทุกครั้ง จึงเปิดกราฟใหม่แยกต่างหากเพื่อแปะ EA แล้วอ่านจากกราฟนั้นแทน
void OnStart()
{
   long target = ChartOpen(_Symbol, PERIOD_M5);
   if(target == 0)
   {
      PrintFormat("TELMENTY open chart failed err=%d", GetLastError());
      return;
   }
   ResetLastError();
   bool applied = ChartApplyTemplate(target, "\\Files\\telmenty_attach");
   PrintFormat("TELMENTY apply=%d err=%d", (int)applied, GetLastError());
   for(int t=0; t<240; t++)
   {
      if(StringLen(ChartGetString(target, CHART_EXPERT_NAME)) > 0)
      {
         bool ok = ChartSaveTemplate(target, "\\Files\\telmenty_inputs");
         PrintFormat("TELMENTY saved=%d err=%d", (int)ok, GetLastError());
         if(ok)
         {
            ChartClose(target);
            return;
         }
      }
      Sleep(250);
   }
   PrintFormat("TELMENTY no expert chart (EA removed itself or failed OnInit) err=%d", GetLastError());
   ChartClose(target);
}
