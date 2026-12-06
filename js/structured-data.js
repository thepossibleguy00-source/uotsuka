/* =========================================================
   nexus 開催イベントの構造化データ（schema.org/Event, JSON-LD）
   設定は js/config.js の SEO を編集してください（このファイルは通常変更不要）。

   - 表示中の開催枠（js/schedule.js が通知）ごとに Event を生成します
   - 会場（VENUE）が未入力の間は何も出力しません
   ========================================================= */
(function () {
  "use strict";

  const SEO = (window.NEXUS_CONFIG && window.NEXUS_CONFIG.SEO) || {};
  const VENUE = SEO.VENUE || {};
  const SCRIPT_ID = "nexus-event-jsonld";

  function venueReady() {
    return Boolean(VENUE.name && VENUE.streetAddress && VENUE.addressLocality);
  }

  // "2026-12-28" + "11:00〜12:00" → ["2026-12-28T11:00:00+09:00", "2026-12-28T12:00:00+09:00"]
  function isoRange(date, time) {
    const [start, end] = time.split("〜");
    return [`${date}T${start}:00+09:00`, `${date}T${end}:00+09:00`];
  }

  function buildEvent(slot) {
    const [startDate, endDate] = isoRange(slot.date, slot.time);
    const url = (SEO.SITE_URL || "") + "#schedule";
    const address = {
      "@type": "PostalAddress",
      streetAddress: VENUE.streetAddress,
      addressLocality: VENUE.addressLocality,
      addressRegion: VENUE.addressRegion || undefined,
      postalCode: VENUE.postalCode || undefined,
      addressCountry: "JP",
    };
    return {
      "@type": "Event",
      name: SEO.EVENT_NAME,
      description: SEO.EVENT_DESCRIPTION,
      image: SEO.EVENT_IMAGE ? [SEO.EVENT_IMAGE] : undefined,
      startDate,
      endDate,
      eventStatus: "https://schema.org/EventScheduled",
      eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
      location: { "@type": "Place", name: VENUE.name, address },
      organizer: { "@type": "Organization", name: SEO.ORGANIZER_NAME, url: SEO.SITE_URL },
      offers: (SEO.OFFERS || []).map(o => ({
        "@type": "Offer",
        name: o.name,
        price: String(o.price),
        priceCurrency: "JPY",
        availability: slot.full ? "https://schema.org/SoldOut" : "https://schema.org/InStock",
        url,
      })),
    };
  }

  function update(slots) {
    const old = document.getElementById(SCRIPT_ID);
    if (!venueReady() || !slots.length) {
      if (old) old.remove();
      return;
    }
    const el = old || document.createElement("script");
    el.type = "application/ld+json";
    el.id = SCRIPT_ID;
    el.textContent = JSON.stringify({ "@context": "https://schema.org", "@graph": slots.map(buildEvent) });
    if (!old) document.head.appendChild(el);
  }

  document.addEventListener("nexus:schedule", e => {
    try { update(Array.isArray(e.detail) ? e.detail : []); } catch (err) { console.warn(err); }
  });
})();
