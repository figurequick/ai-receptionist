const fs = require('node:fs');
const path = require('node:path');

function formatCents(cents) {
  const amount = Number(cents) / 100;
  if (!Number.isFinite(amount)) throw new Error(`invalid offer amount: ${cents}`);
  const dollars = Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return `$${dollars}`;
}

function plainCents(cents) {
  return formatCents(cents).slice(1).replace(/,/g, '');
}

function priceValues(offers) {
  return {
    founding_monthly: formatCents(offers.founding.monthly_cents),
    standard_monthly: formatCents(offers.standard.monthly_cents),
    standard_setup: formatCents(offers.standard.setup_cents),
    founding_setup: formatCents(offers.founding.setup_cents),
    founding_trial_price: formatCents(offers.founding.trial_price_cents),
    founding_trial_days: String(offers.founding.trial_days)
  };
}

function replaceTextPrices(text, values) {
  const monthly = text.replace(/\$[\d,]+(?:\.\d{1,2})?(?=\s*(?:\/month|per\s+month|\/mo)\b)/gi, (amount, offset) => {
    const prefix = text.slice(Math.max(0, offset - 100), offset);
    const suffix = text.slice(offset, Math.min(text.length, offset + 80));
    return /\bstandard\b|after.{0,100}(?:founding|first\s+\d+\s+(?:shops|members))/i.test(prefix) || /\blater\b/i.test(suffix)
      ? values.standard_monthly
      : values.founding_monthly;
  });
  const setup = monthly.replace(/\$[\d,]+(?:\.\d{1,2})?(?=\s*(?:one-time\s+)?setup(?:\s+fee)?\b)/gi, (amount, offset) => {
    const sentenceStart = monthly.lastIndexOf('.', offset) + 1;
    const sentenceEndMatch = /\.(?=\s|$)/g;
    sentenceEndMatch.lastIndex = offset;
    const sentenceEnd = sentenceEndMatch.exec(monthly)?.index ?? monthly.length;
    const context = monthly.slice(sentenceStart, sentenceEnd);
    return /founding/i.test(context) ? values.founding_setup : values.standard_setup;
  });
  const trialPrice = setup.replace(
    /\$[\d,]+(?:\.\d{1,2})?(\s+for\s+(?:your\s+)?(?:first\s+)?)(\d+)(\s+days?\b)/gi,
    (...matches) => `${values.founding_trial_price}${matches[1]}${values.founding_trial_days}${matches[3]}`
  );
  return trialPrice.replace(
    /\b((?:the\s+)?first\s+)\d+(\s+days?\s+free\b)/gi,
    (_, prefix, suffix) => `${prefix}${values.founding_trial_days}${suffix}`
  );
}

function updateJsonLdValue(value, values, offers) {
  if (Array.isArray(value)) return value.map(item => updateJsonLdValue(item, values, offers));
  if (!value || typeof value !== 'object') return value;

  const isOffer = value['@type'] === 'Offer';
  for (const [key, item] of Object.entries(value)) {
    if (isOffer && key === 'price') {
      value[key] = plainCents(offers.founding.monthly_cents);
    } else if (typeof item === 'string') {
      value[key] = replaceTextPrices(item, values);
    } else {
      value[key] = updateJsonLdValue(item, values, offers);
    }
  }
  return value;
}

function replaceJsonLd(source, values, offers, file) {
  return source.replace(
    /(<script\b[^>]*\btype=(["'])application\/ld\+json\2[^>]*>)([\s\S]*?)(<\/script\s*>)/gi,
    (script, opening, quote, body, closing) => {
      if (body.includes('{{') || body.includes('{%')) return script;
      let json;
      try {
        json = JSON.parse(body);
      } catch (error) {
        throw new Error(`invalid JSON-LD in ${file}: ${error.message}`);
      }
      return `${opening}${JSON.stringify(updateJsonLdValue(json, values, offers))}${closing}`;
    }
  );
}

function replaceMarkedPrices(source, values, file) {
  const markedAttributes = source.replace(
    /<(meta|input)\b[^>]*\bdata-price=(["'])([a-z][\w-]*)\2[^>]*>/gi,
    (element, tag, quote, key) => {
      if (!Object.prototype.hasOwnProperty.call(values, key)) throw new Error(`unknown data-price="${key}" in ${file}`);
      const attributeName = tag.toLowerCase() === 'meta' ? 'content' : 'value';
      const attributePattern = new RegExp(`\\b${attributeName}=(["'])([\\s\\S]*?)\\1`, 'i');
      return element.replace(attributePattern, (attribute, contentQuote, content) => {
        const updated = content.replace(/\b\d+(?=\s*(?:[-‐‑‒–—]\s*day\b|days?\b))/g, values[key]);
        return `${attributeName}=${contentQuote}${updated}${contentQuote}`;
      });
    }
  );
  return markedAttributes.replace(
    /(<([a-z][\w:-]*)\b[^>]*\bdata-price=(["'])([a-z][\w-]*)\3[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi,
    (element, opening, tag, quote, key, content, closing) => {
      if (!Object.prototype.hasOwnProperty.call(values, key)) throw new Error(`unknown data-price="${key}" in ${file}`);
      return `${opening}${values[key]}${closing}`;
    }
  );
}

function listFiles(directory, include) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory)
    .filter(include)
    .sort()
    .map(name => path.join(directory, name));
}

function buildPricing(root, { check = false } = {}) {
  const offers = require(path.join(root, 'netlify/lib/offer.js')).OFFERS;
  const values = priceValues(offers);
  const files = [
    ...listFiles(path.join(root, 'site'), name => name.endsWith('.html')),
    ...listFiles(path.join(root, 'templates'), name => name.endsWith('.j2') || name.endsWith('.html'))
  ];
  const changed = [];

  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const output = replaceJsonLd(
      replaceMarkedPrices(source, values, path.relative(root, file)),
      values,
      offers,
      path.relative(root, file)
    );
    if (output === source) continue;
    changed.push(path.relative(root, file));
    if (!check) fs.writeFileSync(file, output);
  }

  if (check && changed.length) {
    console.error(`Pricing output is stale:\n${changed.map(file => ` - ${file}`).join('\n')}`);
    return false;
  }
  if (check) console.log(`Pricing output is current (${files.length} files checked).`);
  else console.log(`Pricing output updated (${changed.length} files changed).`);
  return true;
}

function main(args) {
  const rootIndex = args.indexOf('--root');
  if (rootIndex >= 0 && !args[rootIndex + 1]) throw new Error('--root requires a directory');
  const root = path.resolve(rootIndex >= 0 ? args[rootIndex + 1] : path.join(__dirname, '..'));
  const check = args.includes('--check');
  if (!buildPricing(root, { check })) process.exitCode = 1;
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { buildPricing, formatCents, priceValues };
