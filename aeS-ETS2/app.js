import { createClient } from "https://esm.sh/@supabase/supabase-js@2.90.1";

(() => {
  const config = window.AES_ETS2_CONFIG || {};
  const fallback = [{
    id:"optimizer",slug:"aes-optimizer",title:"aeS Optimizer",
    summary:"Лёгкий профиль настроек для более плавной игры и удобного запуска ETS2.",
    description:"Первый инструмент aeS для ETS2. Скрипт создаёт резервную копию config.cfg и предлагает аккуратные настройки полноэкранного режима и вертикальной синхронизации. Изменения можно отменить восстановлением резервной копии. Результат зависит от ПК, монитора и версии игры: гарантированного прироста FPS нет.",
    version:"1.0.0",game_versions:["1.50–1.57"],category:"optimization",
    file_size:"4 KB",downloads:0,download_url:"./downloads/aeS-Optimizer.ps1",
    updated_at:"2026-12-26",featured:true
  }];
  let mods = fallback, category = "all";
  const grid = document.getElementById("modGrid");
  const count = document.getElementById("catalogCount");
  const search = document.getElementById("searchInput");
  const dialog = document.getElementById("modDialog");
  const icons = {optimization:"↗",gameplay:"◈",graphics:"✳",other:"＋"};
  const labels = {optimization:"ОПТИМИЗАЦИЯ",gameplay:"ГЕЙМПЛЕЙ",graphics:"ГРАФИКА",other:"ДРУГОЕ"};
  const esc = s => String(s ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  async function load() {
    try {
      if (!config.supabaseUrl || !config.supabaseKey) throw new Error("Supabase config missing");
      const client = createClient(config.supabaseUrl,config.supabaseKey);
      const {data,error} = await client.from("aes_ets2_mods").select("*").eq("status","published").order("featured",{ascending:false}).order("created_at",{ascending:false});
      if (error) throw error;
      if (data?.length) mods = data;
    } catch (e) { console.info("aeS catalog: using built-in starter listing",e.message); }
    render();
  }
  function render() {
    const term = search.value.trim().toLowerCase();
    const visible = mods.filter(m => (category==="all" || m.category===category) && [m.title,m.summary,m.description].join(" ").toLowerCase().includes(term));
    count.textContent = String(visible.length).padStart(2,"0")+" МОДИФИКАЦИЙ";
    grid.innerHTML = visible.length ? visible.map(m=>`<article class="mod-card" data-slug="${esc(m.slug)}" tabindex="0"><div class="mod-card-top"><div class="mod-icon">${icons[m.category]||"◈"}</div><span class="tag">${labels[m.category]||"МОД"}</span></div><h3>${esc(m.title)}</h3><p>${esc(m.summary||"Модификация от автора.")}</p><div class="mod-card-bottom"><span>${esc((m.game_versions||[]).join(", ")||"Версия — у автора")}</span><b>Подробнее ↗</b></div></article>`).join("") : '<div class="empty">Ничего не найдено. Попробуй изменить запрос или категорию.</div>';
    grid.querySelectorAll(".mod-card").forEach(card=>{card.addEventListener("click",()=>openMod(card.dataset.slug));card.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();openMod(card.dataset.slug)}})});
  }
  function openMod(slug) {
    const m=mods.find(x=>x.slug===slug); if(!m)return;
    document.getElementById("dialogContent").innerHTML=`<div class="eyebrow">МОДИФИКАЦИЯ aeS</div><h2>${esc(m.title)}</h2><div class="dialog-meta"><span class="tag">${labels[m.category]||"МОД"}</span><span class="tag">v${esc(m.version||"1.0")}</span></div><p class="dialog-description">${esc(m.description||m.summary)}</p><div class="dialog-details"><span>Совместимость: ${esc((m.game_versions||[]).join(", ")||"уточняй у автора")}</span><span>Размер: ${esc(m.file_size||"—")}</span></div><a class="button primary dialog-download" href="${esc(m.download_url||"#")}" target="_blank" rel="noopener noreferrer">Открыть страницу мода <span>↗</span></a>`;
    dialog.showModal();
  }
  document.getElementById("closeDialog").addEventListener("click",()=>dialog.close());
  dialog.addEventListener("click",e=>{if(e.target===dialog)dialog.close()});
  search.addEventListener("input",render);
  document.getElementById("filters").addEventListener("click",e=>{const b=e.target.closest("[data-category]");if(!b)return;category=b.dataset.category;document.querySelectorAll(".filter").forEach(x=>x.classList.toggle("active",x===b));render()});
  load();
})();