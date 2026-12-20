const CHECK_FROM = process.env.DEMO_CHECK_FROM_NUMBER || '+13183746366';

function isDemoCheckCall(caller, toNumber) {
  return caller === CHECK_FROM &&
    !!process.env.TT_DEMO_NUMBER &&
    toNumber === process.env.TT_DEMO_NUMBER;
}

module.exports = { CHECK_FROM, isDemoCheckCall };
