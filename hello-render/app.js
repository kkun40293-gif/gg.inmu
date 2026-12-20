(function () {
  var clock = document.getElementById("clock");
  var dateEl = document.getElementById("date");

  var timeFmt = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  var dateFmt = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  });

  function tick() {
    var now = new Date();
    clock.textContent = timeFmt.format(now);
    dateEl.textContent = dateFmt.format(now);
  }
  tick();
  setInterval(tick, 1000);

  var count = 0;
  try {
    count = parseInt(localStorage.getItem("count") || "0", 10) || 0;
  } catch (e) {}
  var countEl = document.getElementById("count");
  countEl.textContent = String(count);

  document.getElementById("btn").addEventListener("click", function () {
    count += 1;
    countEl.textContent = String(count);
    try {
      localStorage.setItem("count", String(count));
    } catch (e) {}
  });
})();
