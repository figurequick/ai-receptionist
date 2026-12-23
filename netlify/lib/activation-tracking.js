// Activation tracking for founding-member billing.
// Records when a customer's service starts, calculates 30-day introductory period.

/**
 * Record customer activation (service start date).
 * Called when AI receptionist setup is complete and customer can receive calls.
 * Returns activation data without requiring database access.
 * 
 * @param {object} client - Customer record (must have id)
 * @returns {object} Activation data {activated_at, trial_expires_at} or null
 */
function recordActivation(client) {
  if (!client || !client.id) {
    return null;
  }
  
  // Only record activation once per client
  if (client.activated_at) {
    return { activated_at: client.activated_at, trial_expires_at: client.trial_expires_at };
  }
  
  const now = new Date();
  
  // Record activation timestamp
  const activated_at = now.toISOString();
  
  // Calculate 30-day introductory period end date
  const thirtyDaysLater = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const trial_expires_at = thirtyDaysLater.toISOString();
  
  return { activated_at, trial_expires_at };
}

/**
 * Calculate days remaining in introductory period.
 * 
 * @param {object} client - Customer record
 * @returns {number} Days remaining (negative if past due, null if not activated)
 */
function daysUntilPaymentDue(client) {
  if (!client || !client.trial_expires_at) return null;
  
  const now = new Date();
  const expiresAt = new Date(client.trial_expires_at);
  const daysRemaining = Math.ceil((expiresAt - now) / (1000 * 60 * 60 * 24));
  
  return daysRemaining;
}

/**
 * Check if payment is due (30-day introductory period has ended).
 * 
 * @param {object} client - Customer record
 * @returns {boolean} True if past 30-day period, false otherwise
 */
function isPaymentDue(client) {
  const daysRemaining = daysUntilPaymentDue(client);
  return daysRemaining !== null && daysRemaining <= 0;
}

/**
 * Record that Jacob has sent the payment link.
 * Called manually by operator after customer's 30-day introductory period.
 * 
 * @param {object} client - Customer record to update
 * @returns {object} Updated fields {payment_link_sent_at}
 */
function recordPaymentLinkSent(client) {
  if (!client) {
    return null;
  }
  
  const payment_link_sent_at = new Date().toISOString();
  return { payment_link_sent_at };
}

/**
 * Record that payment has been received (Stripe webhook callback).
 * Called automatically when Stripe payment succeeds.
 * 
 * @param {object} client - Customer record to update
 * @param {string} stripeSubscriptionId - Subscription ID from Stripe
 * @returns {object} Updated fields {payment_received_at, stripe_subscription_id}
 */
function recordPaymentReceived(client, stripeSubscriptionId) {
  if (!client) {
    return null;
  }
  
  const payment_received_at = new Date().toISOString();
  const result = { payment_received_at };
  if (stripeSubscriptionId) {
    result.stripe_subscription_id = stripeSubscriptionId;
  }
  
  return result;
}

exports.recordActivation = recordActivation;
exports.daysUntilPaymentDue = daysUntilPaymentDue;
exports.isPaymentDue = isPaymentDue;
exports.recordPaymentLinkSent = recordPaymentLinkSent;
exports.recordPaymentReceived = recordPaymentReceived;

