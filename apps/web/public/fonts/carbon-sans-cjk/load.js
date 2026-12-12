// Orders Carbon Sans JP, SC and TC by the reader's languages, then loads their
// faces without blocking the page. The site and the docs both load this file.
(function () {
  var JP = '"Carbon Sans JP", "Carbon Sans SC", "Carbon Sans TC"';
  var SC = '"Carbon Sans SC", "Carbon Sans TC", "Carbon Sans JP"';
  var TC = '"Carbon Sans TC", "Carbon Sans SC", "Carbon Sans JP"';
  var order = SC;
  var languages = navigator.languages || [navigator.language || ""];
  for (var i = 0; i < languages.length; i++) {
    var tag = String(languages[i]).toLowerCase();
    if (tag === "ja" || tag.indexOf("ja-") === 0) { order = JP; break; }
    if (tag === "zh" || tag.indexOf("zh-") === 0) {
      order = /^zh-(hant|tw|hk|mo)\b/.test(tag) ? TC : SC;
      break;
    }
  }
  document.documentElement.style.setProperty("--carbon-sans-cjk", order);

  var script = document.currentScript;
  var link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL("carbon-sans-cjk.css", script ? script.src : location.origin + "/fonts/carbon-sans-cjk/").href;
  document.head.appendChild(link);
})();
