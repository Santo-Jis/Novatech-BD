// পেইড সাবস্ক্রিপশনের মেয়াদ — শেষ হওয়ার পর GRACE_DAYS দিন ছাড়, তারপর বন্ধ।
// subscription_ends_at না থাকলে কখনো বন্ধ হয় না।
const GRACE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

// → 'ok' | 'grace' | 'expired'
const getSubscriptionState = (tenant, now = Date.now()) => {
    if (!tenant || tenant.status !== 'active' || !tenant.subscription_ends_at) return 'ok';
    const endsAt = new Date(tenant.subscription_ends_at).getTime();
    if (now <= endsAt) return 'ok';
    return now <= endsAt + GRACE_DAYS * DAY_MS ? 'grace' : 'expired';
};

module.exports = { GRACE_DAYS, getSubscriptionState };
