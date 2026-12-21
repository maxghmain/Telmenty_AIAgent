// ตัวช่วยของ Telmenty: บันทึก Template ของกราฟที่มี EA เพื่อให้โปรแกรมอ่านรายการ Input ได้ (19 ธ.ค. 2026 ผู้ใช้สั่ง)
void OnStart()
{
   for(int t=0; t<120; t++)
   {
      for(long id=ChartFirst(); id>=0; id=ChartNext(id))
      {
         if(StringLen(ChartGetString(id,CHART_EXPERT_NAME))==0) continue;
         bool ok=ChartSaveTemplate(id,"\\Files\\telmenty_inputs");
         PrintFormat("TELMENTY saved=%d err=%d",(int)ok,GetLastError());
         if(ok) return;
      }
      Sleep(500);
   }
   Print("TELMENTY no expert chart");
}
