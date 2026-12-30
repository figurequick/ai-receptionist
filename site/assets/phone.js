/* Central phone DISPLAY formatting: (318) 555-0142.
   Mirror of netlify/lib/phone.js. Display only — tel:/sms: hrefs,
   stored values and forwarding dial codes stay raw/E.164. */
(function () {
  'use strict';
  function formatPhone(value) {
    var raw = String(value == null ? '' : value).trim();
    if (!raw) return '';
    var ext = raw.match(/(?:x|ext\.?|extension)\s*(\d{1,6})$/i);
    var digits = raw.replace(/\D/g, '');
    var national = null;
    if (digits.length === 10) national = digits;
    else if (digits.length === 11 && digits.charAt(0) === '1') national = digits.slice(1);
    else if (ext && digits.length > 10) {
      var core = digits.slice(0, digits.length - ext[1].length);
      if (core.length === 10) national = core;
      else if (core.length === 11 && core.charAt(0) === '1') national = core.slice(1);
    }
    if (!national) return raw;
    var pretty = '(' + national.slice(0, 3) + ') ' + national.slice(3, 6) + '-' + national.slice(6);
    return ext && digits.length > 10 ? pretty + ' x' + ext[1] : pretty;
  }
  window.ttFormatPhone = formatPhone;
})();
