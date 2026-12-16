(function(){
const b=document.getElementById('fedb-import-all'),s=document.getElementById('fedb-import-status');if(!b||!s)return;
b.onclick=async()=>{const api=window.CloudTraining;if(!api?.isAdmin||!api.ready){s.textContent='請以管理員登入並等待同步完成';return;}if(!confirm('將全部 887 個外部基礎動作加入目前公用動作庫？原有動作及訓練紀錄不會修改；已匯入的來源 ID 會略過。'))return;
b.disabled=true;try{s.textContent='正在載入及驗證基礎動作…';const response=await fetch('assets/fedb-app-catalog.json');if(!response.ok)throw Error('資料下載失敗');const rows=await response.json();const result=await api.importBaseCatalog(rows,p=>{s.textContent='新增 '+p.added+'，略過 '+p.skipped+' ／ '+p.total;});s.textContent='匯入完成：新增 '+result.added+'，略過 '+result.skipped+'。';}catch(e){s.textContent='匯入中止：'+e.message+'。已成功加入的資料會保留，可再次執行。';}finally{b.disabled=false;}};
})();