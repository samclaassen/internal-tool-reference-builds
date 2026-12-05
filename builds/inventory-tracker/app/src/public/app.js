// Progressive enhancement only: every form works without this script.
(function () {
  'use strict';

  // Quantity steppers: the − and + buttons are hidden until this script runs.
  document.querySelectorAll('button.step[data-target]').forEach(function (btn) {
    var input = document.getElementById(btn.getAttribute('data-target'));
    if (!input) return;
    btn.hidden = false;
    btn.addEventListener('click', function () {
      var min = input.min === '' ? -Infinity : Number(input.min);
      var current = parseInt(input.value, 10);
      if (isNaN(current)) current = min > 0 ? min : 0;
      var next = current + Number(btn.getAttribute('data-step'));
      if (next < min) next = min;
      input.value = String(next);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  });

  // Stop a double tap from recording the same use or move twice.
  document.querySelectorAll('form[data-once]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      if (form.getAttribute('data-submitting')) { e.preventDefault(); return; }
      form.setAttribute('data-submitting', '1');
      form.querySelectorAll('button[type="submit"]').forEach(function (b) { b.setAttribute('aria-disabled', 'true'); });
    });
  });

  // Coming back to a page from the browser history makes its forms usable again.
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    document.querySelectorAll('form[data-submitting]').forEach(function (form) {
      form.removeAttribute('data-submitting');
      form.querySelectorAll('button[aria-disabled]').forEach(function (b) { b.removeAttribute('aria-disabled'); });
    });
  });

  // Print button on the label sheet.
  document.querySelectorAll('[data-print]').forEach(function (btn) {
    btn.addEventListener('click', function () { window.print(); });
  });

  // Scan screen: the camera reads QR codes and barcodes with the browser's BarcodeDetector.
  var scanner = document.querySelector('[data-scanner]');
  if (!scanner) return;
  var video = scanner.querySelector('[data-scan-video]');
  var status = scanner.querySelector('[data-scan-status]');
  var startBtn = scanner.querySelector('[data-scan-start]');
  var stopBtn = scanner.querySelector('[data-scan-stop]');
  var form = document.querySelector('[data-scan-form]');
  var input = form && form.querySelector('input[name="code"]');
  var stream = null;
  var timer = null;
  var detector = null;

  function say(text) { status.textContent = text; }

  var hasCamera = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  if (!('BarcodeDetector' in window) || !hasCamera) {
    say(!hasCamera
      ? 'This browser cannot open the camera here (it needs a secure https connection). Point your phone’s camera app at a QR label, or type the code below.'
      : 'This browser cannot read codes from the camera. Point your phone’s camera app at a QR label to open it, or type the code below.');
    return;
  }

  function stop() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    video.hidden = true;
    stopBtn.hidden = true;
    startBtn.hidden = false;
  }

  function found(value) {
    stop();
    say('Found ' + value + '. Opening…');
    input.value = value;
    form.submit();
  }

  function tick() {
    if (!stream) return;
    detector.detect(video).then(function (codes) {
      if (codes && codes.length && codes[0].rawValue) return found(codes[0].rawValue);
      timer = setTimeout(tick, 150);
    }).catch(function () { timer = setTimeout(tick, 300); });
  }

  function start() {
    say('Opening the camera…');
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }).then(function (s) {
      stream = s;
      video.srcObject = s;
      video.hidden = false;
      startBtn.hidden = true;
      stopBtn.hidden = false;
      return video.play();
    }).then(function () {
      say('Point the camera at a QR label or a product barcode.');
      tick();
    }).catch(function (err) {
      stop();
      say('The camera could not be opened (' + (err && err.name ? err.name : 'error') + '). Type the code below instead.');
    });
  }

  var wanted = ['qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'];
  var getFormats = window.BarcodeDetector.getSupportedFormats ? window.BarcodeDetector.getSupportedFormats() : Promise.resolve(wanted);
  getFormats.then(function (supported) {
    var formats = wanted.filter(function (f) { return supported.indexOf(f) !== -1; });
    if (!formats.length) {
      say('This browser cannot read QR codes or barcodes from the camera. Type the code below instead.');
      return;
    }
    detector = new window.BarcodeDetector({ formats: formats });
    startBtn.addEventListener('click', start);
    stopBtn.addEventListener('click', stop);
    window.addEventListener('pagehide', stop);
    startBtn.hidden = false;
    start();
  }).catch(function () {
    say('This browser cannot read codes from the camera. Type the code below instead.');
  });
})();
