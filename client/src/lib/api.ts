const API_BASE = '/api';

function getAuthHeaders(): Record<string, string> {
  const token = localStorage.getItem('tsb_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init?.headers) {
    const h = init.headers;
    if (h instanceof Headers) {
      h.forEach((v, k) => { headers[k] = v; });
    } else if (Array.isArray(h)) {
      h.forEach(([k, v]) => { headers[k] = v; });
    } else {
      Object.assign(headers, h);
    }
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method: init?.method,
    body: init?.body,
    headers,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Request failed' }));
    throw new Error((err as { error?: string; message?: string }).error ?? (err as { message?: string }).message ?? 'Request failed');
  }

  return res.json() as Promise<T>;
}

async function authRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const authHeaders = getAuthHeaders();
  const existingHeaders = init?.headers || {};
  return request<T>(path, {
    method: init?.method,
    body: init?.body,
    headers: {
      ...authHeaders,
      ...(existingHeaders as Record<string, string>),
    },
  });
}

export async function fetchProducts() {
  return request<unknown[]>('/products');
}

export async function fetchFeaturedProducts() {
  return request<unknown[]>('/products/featured');
}

export async function fetchProduct(id: string) {
  return request<unknown>(`/products/${id}`);
}

export async function submitQuote(data: Record<string, unknown>) {
  return request<unknown>('/quotes', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function login(credentials: { email: string; password: string }) {
  return request<{ token: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify(credentials),
  });
}

// 2026-09-09 bot defenses: the auth page fetches a signup token on MOUNT
// (the server requires it to be at least 3s old at submit — trivial for a
// human, a hurdle for a bot POSTing straight at the API). /register then
// answers { ok } whether or not the email was new, and the CALLER signs in
// with the same credentials — which only works for a genuinely new account
// or the email's real owner.
export async function getSignupToken() {
  return request<{ token: string }>('/auth/signup-token');
}

export async function register(data: {
  name: string; email: string; password: string; phone?: string;
  signup_token: string;
  /** sha256 hex of `${signup_token}:${email.toLowerCase()}` — computed in browser JS. */
  signup_proof: string;
  /** Honeypot — the visible form never fills this. */
  company_website?: string;
}) {
  return request<{ ok: boolean }>('/auth/register', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function syncProducts() {
  return authRequest<unknown>('/admin/sync-products', {
    method: 'POST',
  });
}

// Admin API
/**
 * What a job costs and what has been collected, resolved server-side by
 * lib/orderMoney.js. The invoice wins whenever one exists; an unbilled
 * quote falls back to its own price. Read this instead of doing arithmetic
 * on estimated_price / deposit_amount, which are a copy that drifts.
 *
 * Optional because older cached payloads predate it — treat its absence as
 * "fall back to the legacy columns", never as "nothing is owed".
 */
export interface OrderMoney {
  total: number;
  collected: number;
  due: number;
  source: 'invoice' | 'quote' | 'none';
  paidInFull: boolean;
  invoiceCount: number;
}

export interface Quote {
  id: string;
  /** Resolved money for this job — see OrderMoney. */
  money?: OrderMoney;
  createdAt: string;
  created_at?: string;
  customerName: string;
  customer_name?: string;
  customerEmail: string;
  customer_email?: string;
  customerPhone?: string;
  customer_phone?: string;
  productName: string;
  product_name?: string;
  quantity: number;
  status: 'pending' | 'reviewed' | 'quoted' | 'accepted' | 'awaiting_approval' | 'approved' | 'in_production' | 'ready' | 'completed' | 'rejected';
  estimated_price?: number | null;
  /** The quote's accept/pay token — returned only by /me/quotes (the
   *  customer's own orders), so the Account page can build the same
   *  pay-balance link the emails use. */
  accept_token?: string | null;
  notes?: string;
  sizes?: unknown;
  print_areas?: unknown;
  design_type?: string;
  design_url?: string | null;
  /** Everything the customer uploaded. design_url is only the FIRST one, so
   *  anything reading design_url alone silently drops the rest. */
  source_upload_urls?: string[] | null;
  extra_design_urls?: string[] | null;
  mockup_image_url?: string | null;
  mockup_image_url_back?: string | null;
  /** Sleeve proofs. A quote can carry one without a back, so anything that
   *  reads only front+back shows an incomplete proof. */
  mockup_image_url_sleeve?: string | null;
  mockup_image_url_sleeve_left?: string | null;
  /** Set when the customer rules on a proof; cleared when a revision goes
   *  out, which is what distinguishes a first send from a re-approval. */
  /** Additional addresses copied on every customer-facing send for this
   *  quote. customer_email stays the primary (replies, receipts). */
  cc_emails?: string[];
  mockup_approved_at?: string | null;
  mockup_rejected_at?: string | null;
  mockup_revision?: number | null;
  extra_mockups?: ExtraMockup[];
  price_breakdown?: PriceBreakdown | null;
  deposit_amount?: number | null;
  color?: string;
  shipping_address?: unknown;
  date_needed?: string;
  shipping_method?: string;
  admin_notes?: string | null;
  triage?: {
    urgency?: 'low' | 'medium' | 'high' | 'rush';
    complexity?: 'simple' | 'moderate' | 'complex';
    estimated_hours?: number;
    summary?: string;
  } | null;
  items?: QuoteItem[];
  inputs_json?: unknown | null;
  accepted_at?: string | null;
  balance_paid_at?: string | null;
  /** Production sub-stage timestamps: blanks_ordered / print_ordered /
   *  press_in_progress / pressed, plus delivered ('pickup'|'mailed') and
   *  delivered_at once the job leaves the shop. */
  production_steps?: Record<string, string> | null;
}

export interface QuoteItem {
  id?: number;             // missing for not-yet-persisted draft rows
  position?: number;
  product_id?: number | null;
  product_name?: string | null;
  color?: string | null;
  sizes?: Array<{ size: string; quantity: number }> | unknown;
  quantity?: number | null;
  print_areas?: string[] | unknown;
  design_url?: string | null;
  unit_price?: number | string | null;
  line_total?: number | string | null;
  notes?: string | null;
  // 'fee' = non-apparel charge line (delivery, bagging, gift wrap, art,
  // digitizing, misc). Fees are excluded from the quote's garment count and
  // can never become its headline product. Absent/anything else = 'product'.
  item_type?: 'product' | 'fee' | string | null;
}

export interface Product {
  id: string;
  name: string;
  brand: string;
  category: string;
  price: number;
  base_price?: number;
  custom_price?: number | null;
  price_visible?: boolean;
  image_url?: string;
  colors: string[];
}

export interface Category {
  id: string;
  name: string;
  parentId: string | null;
  parentName: string | null;
  description: string;
}

export interface DashboardStats {
  totalQuotes: number;
  pendingQuotes: number;
  totalProducts: number;
  totalCategories: number;
}

export async function fetchDashboardStats(): Promise<DashboardStats> {
  // Build stats from multiple endpoints
  const [quotesRes, productsRes, categoriesRes] = await Promise.all([
    fetch(`${API_BASE}/quotes`, { headers: { ...getAuthHeaders() } }).then(r => r.ok ? r.json() : { quotes: [] }),
    fetch(`${API_BASE}/products?limit=1`).then(r => r.ok ? r.json() : { total: 0 }),
    fetch(`${API_BASE}/categories`).then(r => r.ok ? r.json() : []),
  ]);
  const quotes = Array.isArray(quotesRes) ? quotesRes : quotesRes.quotes || [];
  return {
    totalQuotes: quotes.length,
    pendingQuotes: quotes.filter((q: Quote) => q.status === 'pending').length,
    totalProducts: productsRes.total || 0,
    totalCategories: Array.isArray(categoriesRes) ? categoriesRes.length : 0,
  };
}

// Non-responsive quote archive analytics (marketing / geo studies). Shapes
// mirror /api/quotes/admin/archive-analytics and /non-buying.
export type QuoteArchiveAnalytics = {
  totals: { archived_quotes: number; lost_quote_value: string; unique_customers: number };
  monthly: Array<{ month: string; count: number }>;
  by_state: Array<{ state: string; count: number }>;
  by_city: Array<{ city: string; state: string | null; count: number }>;
  non_buying_customers: number;
};
export type NonBuyingCustomer = {
  id: number; email: string; name: string | null; phone: string | null;
  city: string | null; state: string | null; zip: string | null;
  quote_count: number; total_quoted_value: string;
  first_quote_at: string | null; last_quote_at: string | null;
};
export async function fetchQuoteArchiveAnalytics() {
  return authRequest<QuoteArchiveAnalytics>('/quotes/admin/archive-analytics');
}
export async function fetchNonBuyingCustomers() {
  return authRequest<NonBuyingCustomer[]>('/quotes/admin/non-buying');
}
export async function unarchiveQuote(id: number) {
  return authRequest<Quote>(`/quotes/admin/${id}/unarchive`, { method: 'POST' });
}

export async function fetchQuotes(status?: string, search?: string, sort?: string) {
  const params = new URLSearchParams();
  // The pipeline's "Deposit Paid" tab (filter value 'accepted') means "money
  // received", not the literal status — the server's deposit_paid filter
  // matches every stage where a deposit has actually been collected.
  if (status === 'accepted') status = 'deposit_paid';
  if (status && status !== 'all') params.set('status', status);
  if (search) params.set('search', search);
  if (sort) params.set('sort', sort);
  const query = params.toString() ? `?${params.toString()}` : '';
  return authRequest<Quote[]>(`/quotes${query}`);
}

/**
 * Gang sheet (DTF) orders, for the dashboard's combined list.
 *
 * These live in their own table and have their own admin page, so a paid
 * gang sheet was invisible on the dashboard that calls itself "quotes,
 * accepted orders, and completed jobs in one list" — a real $30 sale sat
 * there unseen while an abandoned quote from the same customer showed.
 *
 * status=all because the dashboard does its own filtering; the endpoint's
 * default hides everything except paid/in_production/ready.
 */
export interface GangSheetOrder {
  id: number;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  length_ft: number | null;
  tier: string | null;
  price_cents: number | null;
  delivery: string | null;
  /** Pixel dimensions of the uploaded artwork. 300 DPI, so these read as
   *  inches when divided — and they are frequently SMALLER than the sheet
   *  length that was purchased. */
  file_width_px: number | null;
  file_height_px: number | null;
  status: string;
  paid_at: string | null;
  created_at: string;
}

export async function fetchGangSheetOrders() {
  return authRequest<GangSheetOrder[]>('/gangsheet-store/admin/orders?status=all');
}

export async function updateAdminNotes(id: string, admin_notes: string) {
  return authRequest<{ id: string; admin_notes: string }>(`/quotes/${id}/admin-notes`, {
    method: 'PATCH',
    body: JSON.stringify({ admin_notes }),
  });
}

export async function fetchAdminCounts() {
  return authRequest<{ pending_quotes: string; active_quotes: string; active_orders: string }>('/admin/stats/counts');
}

// Toggle one production sub-stage (blanks_ordered / print_ordered /
// press_in_progress / pressed), or mark delivery ({ delivered:
// 'pickup' | 'mailed' }) which also completes the quote.
export async function setQuoteProductionStep(
  id: string,
  body: { step: string; done: boolean } | { delivered: 'pickup' | 'mailed' },
) {
  return authRequest<Quote>(`/quotes/${id}/production-step`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function updateQuoteStatus(id: string, status: string) {
  return authRequest<Quote>(`/quotes/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

// Partial update for a quote — any of status / notes / customer contact
// fields. Server accepts them independently so this doubles as the
// "edit customer email/name/phone" mutation.
export async function updateQuoteCustomer(id: string, patch: {
  customer_email?: string;
  customer_name?: string;
  customer_phone?: string;
  /** Additional addresses copied on every customer-facing send. */
  cc_emails?: string[];
}) {
  return authRequest<Quote>(`/quotes/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

// Due date for a job (quotes.date_needed). Pass null to clear it. Sending
// only this field never trips the status-change emails — the server fires
// those off `status`, which this request omits.
export async function updateQuoteDueDate(id: string, date_needed: string | null) {
  return authRequest<Quote>(`/quotes/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ date_needed }),
  });
}

// ── Customer SMS ─────────────────────────────────────────────────────
export interface SmsMessage {
  id: number;
  direction: 'in' | 'out';
  phone: string;
  body: string;
  quote_id: number | null;
  customer_name: string | null;
  num_media: number;
  media: { url: string; content_type: string | null }[];
  read_at: string | null;
  created_at: string;
}

/** Whole conversation with one number, oldest first. Fetching it marks the
 *  customer's replies as read. */
export async function fetchSmsThread(phone: string) {
  return authRequest<SmsMessage[]>(`/sms/thread?phone=${encodeURIComponent(phone)}`);
}

export async function sendCustomerSms(body: {
  phone: string;
  body: string;
  quote_id?: number | string | null;
  /** Public https image URLs (uploaded to Spaces first) — makes it an MMS. */
  media?: { url: string; content_type: string | null }[];
}) {
  return authRequest<SmsMessage>('/sms/send', { method: 'POST', body: JSON.stringify(body) });
}

/** One row per phone number: newest message plus unread reply count. */
export async function fetchSmsInbox() {
  return authRequest<(SmsMessage & { unread: number; thread_key: string })[]>('/sms/inbox');
}

export async function fetchSmsUnreadCount() {
  return authRequest<{ unread: number }>('/sms/unread-count');
}

export async function fetchQuote(id: string) {
  return authRequest<Quote>(`/quotes/${id}`);
}

// ── Art Library catalog ──────────────────────────────────────────────

export interface ArtCategory {
  name: string;
  display_name: string | null;
  position: number;
  count: number;
}

export interface ArtDesign {
  id: number;
  name: string;
  description: string | null;
  image_url: string;
  thumbnail_url: string | null;
  category: string;
  tags: string[];
  width: number | null;
  height: number | null;
  file_size: number | null;
  created_at: string;
}

export async function fetchArtCategories() {
  return request<ArtCategory[]>(`/design/art-categories`);
}

export type ArtSort = 'newest' | 'oldest' | 'name' | 'name_desc' | 'category' | 'largest' | 'smallest';

export async function fetchAdminArtLibrary(
  opts: { category?: string; q?: string; page?: number; limit?: number; sort?: ArtSort } = {},
) {
  const params = new URLSearchParams();
  if (opts.category) params.set('category', opts.category);
  if (opts.q)        params.set('q', opts.q);
  if (opts.page)     params.set('page', String(opts.page));
  if (opts.limit)    params.set('limit', String(opts.limit));
  if (opts.sort)     params.set('sort', opts.sort);
  const qs = params.toString() ? `?${params.toString()}` : '';
  return authRequest<{ designs: ArtDesign[]; total: number; page: number; totalPages: number }>(`/design/admin/art-library${qs}`);
}

// Pull one design's bytes through the admin proxy and hand them to the
// browser as a save. Same-origin so the Authorization header applies, and
// the server sets the filename.
export async function downloadArtDesign(id: number, fallbackName = 'design') {
  const res = await fetch(`/api/design/admin/art-library/${id}/download`, {
    headers: { Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
  });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const blob = await res.blob();
  const disp = res.headers.get('content-disposition') || '';
  const name = /filename="([^"]+)"/.exec(disp)?.[1] || fallbackName;
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke late — Safari aborts the save if the object URL dies too soon.
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

export async function createArtCategory(data: { name: string; display_name?: string | null; position?: number }) {
  return authRequest<ArtCategory>(`/design/admin/art-categories`, {
    method: 'POST', body: JSON.stringify(data),
  });
}

export async function updateArtCategory(
  name: string,
  data: { new_name?: string; display_name?: string | null; position?: number },
) {
  return authRequest<ArtCategory>(`/design/admin/art-categories/${encodeURIComponent(name)}`, {
    method: 'PATCH', body: JSON.stringify(data),
  });
}

export async function deleteArtCategory(name: string, reassignTo = 'general') {
  return authRequest<{ deleted: boolean; reassigned_to: string }>(
    `/design/admin/art-categories/${encodeURIComponent(name)}?reassign_to=${encodeURIComponent(reassignTo)}`,
    { method: 'DELETE' },
  );
}

export async function bulkSetArtCategory(ids: number[], category: string) {
  return authRequest<{ updated: number; ids: number[] }>(`/design/admin/admin-designs/bulk-category`, {
    method: 'PUT', body: JSON.stringify({ ids, category }),
  });
}

// Replace the full set of line items on a quote in one shot. Easiest to
// drive from a single "Save" button in an edit modal — the server diffs.
export async function replaceQuoteItems(quoteId: string, items: QuoteItem[]) {
  return authRequest<Quote>(`/quotes/${quoteId}/items`, {
    method: 'PUT',
    body: JSON.stringify({ items }),
  });
}

// Email the customer the approval link for the Studio mockup linked to
// this quote. Server finds the newest quote-linked mockup, backfills its
// customer contact from the quote, and reuses the mockups send flow (which
// advances the quote to awaiting_approval when its status allows).
// A send that follows a customer decision goes out as a numbered revision:
// the server bumps the revision, invalidates the old approval link, clears
// the stale approval stamp, and the email says it supersedes the last proof.
// `message` is the optional "what changed" note shown above the images.
export async function sendQuoteMockupForApproval(
  quoteId: string | number,
  message?: string,
) {
  return authRequest<{ quote: Quote; approve_url: string; mockup_id: number; is_revision: boolean }>(
    `/quotes/admin/${quoteId}/send-mockup`,
    { method: 'POST', body: JSON.stringify(message ? { message } : {}) },
  );
}

export async function attachMockupToQuote(
  quoteId: string | number,
  payload: { mockup_image_url?: string; mockup_image_url_back?: string | null; mockup_id?: number; add_extra?: boolean },
) {
  return authRequest<Quote>(`/quotes/admin/${quoteId}/mockup`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export interface InstantPriceInput {
  speed?: 'standard' | 'rush' | 'hot_rush';
  sizes: Array<{ size: string; quantity: number }>;
  garmentName: string;
  qualityTier: string;
  methodName: string;
  numLocations: number;
  colorsPerLocation?: number;
  rush?: boolean;
  productSsId?: string;
  rushDays?: number;
  stitches?: number;
  color?: string;
}

export interface InstantPriceResult {
  per_shirt: number;
  total: number;
  quantity: number;
  turnaround_days: number;
  breakdown: {
    num_locations: number;
    colors_per_location: number;
    base: number;
    setup: number;
    quantity_discount: number;
    discount_pct: number;
    rush_surcharge: number;
  };
}

export async function calculateInstantPrice(input: InstantPriceInput) {
  return request<InstantPriceResult>('/quote/calculate', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function fetchAdminProducts(search?: string, page = 1) {
  const params = new URLSearchParams({ limit: '50', page: String(page) });
  if (search) params.set('search', search);
  const data = await request<{ products: Product[]; total: number; totalPages: number; page: number }>(`/products?${params}`);
  return data;
}

export interface CustomProduct {
  id: number;
  name: string;
  description?: string;
  category?: string;
  image_url?: string;
  price?: number;
  price_unit?: string;
  sizes?: unknown;
  options?: unknown;
}

export async function fetchCustomProducts() {
  return authRequest<CustomProduct[]>('/admin/custom-products');
}

export async function fetchCategories() {
  return request<Category[]>('/categories');
}

export async function createCategory(data: { name: string; parentId?: string; description: string }) {
  return authRequest<Category>('/categories', {
    method: 'POST',
    body: JSON.stringify({ name: data.name, parent_id: data.parentId, description: data.description }),
  });
}

export async function deleteCategory(id: string) {
  return authRequest<void>(`/categories/${id}`, {
    method: 'DELETE',
  });
}

export async function generateDesign(data: Record<string, unknown>) {
  return request<unknown>('/design/generate', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export interface PriceBreakdown {
  basePrice: number;
  printingCost: number;
  designFee: number;
  rushFee: number;
  total: number;
  shipping?: number;
  sizeMarkups?: Record<string, string>;
  discountPct?: number;
  discountReason?: string | null;
  discountAmount?: number;
  tax?: number;
  taxExempt?: boolean;
  taxRate?: number;
}

export interface SendQuotePricePayload {
  quoteId: string;
  priceBreakdown: PriceBreakdown;
  message?: string;
}

export async function sendQuotePrice(data: SendQuotePricePayload) {
  // emailError: the price was saved and the quote is live, but the email
  // could not be sent (mail outage / bad address) — text the link instead.
  return authRequest<{ success: boolean; quote: unknown; emailError?: string }>('/quotes/admin/send-price', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// Customer types & API
export interface Customer {
  id: string;
  email: string;
  name: string;
  phone?: string;
  address_street?: string;
  address_city?: string;
  address_state?: string;
  address_zip?: string;
  created_at: string;
  design_count: number;
  quote_count: number;
  // Enrichment from GET /admin/customers (2026-09-09): has this email ever
  // actually paid, how much, and first-party site activity counts.
  buying: boolean;
  paid_orders: number;
  paid_cents: number;
  activity: Record<string, number>;
  last_active: string | null;
}

export interface CustomerInvoiceSummary {
  id: number;
  invoice_number: string;
  quote_id?: number | string | null;
  total: number | string;
  amount_paid: number | string;
  amount_due: number | string;
  status: string;
  payments: unknown;
  created_at: string;
  due_date: string | null;
  sent_at: string | null;
}

export interface CustomerTotals {
  lifetime_paid: number;
  outstanding_balance: number;
  paid_invoice_count: number;
}

export interface CustomerDetail extends Customer {
  designs: CustomerDesign[];
  quotes: CustomerQuote[];
  invoices: CustomerInvoiceSummary[];
  totals: CustomerTotals;
}

export interface CustomerDesign {
  id: string;
  source: 'design' | 'quote' | 'mockup';
  source_id: number;
  name: string;
  product_name: string;
  product_ss_id?: string;
  product_image?: string;
  color_index?: number;
  elements?: unknown[];
  // Per-design canvas dimensions in inches. Null on rows from before the
  // canvas-size feature shipped (PRs #19/#22). Server defaults the column
  // to 12 so reads should be numeric, but we tolerate null for safety.
  canvas_inches?: number | string | null;
  canvas_inches_h?: number | string | null;
  thumbnail?: string;
  mockup_url: string | null;
  print_url: string | null;
  created_at: string;
  user_name: string;
  user_email: string;
  quote_status?: string;
}

export interface CustomerQuote {
  id: string;
  product_name: string;
  quantity: number;
  status: string;
  estimated_price: number | null;
  created_at: string;
}

export interface Order {
  id: string;
  product_name: string;
  quantity: number;
  status: string;
  estimated_price: number | null;
  deposit_amount: number | null;
  accepted_at: string | null;
  balance_paid_at: string | null;
  created_at: string;
  date_needed: string | null;
  notes: string | null;
  admin_notes: string | null;
  shipping_method: string | null;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
}

export async function sendBalanceRequest(quoteId: string) {
  return authRequest<{ success: boolean; balanceDue: number }>('/quotes/admin/send-balance', {
    method: 'POST',
    body: JSON.stringify({ quoteId }),
  });
}

export async function notifyQuoteUpdate(quoteId: string, message?: string) {
  return authRequest<{ success: boolean; total: number; depositPaid: number; balanceDue: number }>(
    '/quotes/admin/notify-update',
    {
      method: 'POST',
      body: JSON.stringify({ quoteId, message }),
    },
  );
}

export interface QuotePriceBreakdown {
  product: {
    name: string;
    unit_price: number;
    quantity: number;
    subtotal: number;
  };
  gang_sheet: {
    roll_width_in: number;
    graphic_width_in: number;
    graphic_height_in: number;
    copies_across: number;
    rows_needed: number;
    rows_per_foot: number;
    copies_per_foot: number;
    feet_needed: number;
    pricing_tier: string;
    is_rush: boolean;
    rate_per_foot: number;
    subtotal: number;
  };
  pressing: number;
  setup_fee: number;
  design_fee: number;
  shipping: number;
  taxable_subtotal: number;
  tax_rate: number;
  tax: number;
}

export async function calculateQuotePrice(input: {
  product_id: number;
  quantity: number;
  graphic_width_in: number;
  graphic_height_in: number;
  pricing_tier?: 'standard' | 'rush' | 'hotRush';
  setup_fee?: number;
  design_fee?: number;
  shipping?: number;
  tax_rate?: number;
}) {
  return authRequest<{ breakdown: QuotePriceBreakdown; total: number }>(
    '/quotes/admin/calculate-price',
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export async function fetchCustomers(search?: string) {
  const query = search ? `?search=${encodeURIComponent(search)}` : '';
  return authRequest<Customer[]>(`/admin/customers${query}`);
}

export async function fetchCustomer(id: string) {
  return authRequest<CustomerDetail>(`/admin/customers/${id}`);
}

export interface BulkImportCustomerRow {
  name: string;
  email: string;
  phone?: string;
}

export interface BulkImportResult {
  created: number;
  updated?: number;
  skipped: number;
  failed: number;
  total: number;
  results: Array<{
    row: number;
    email: string;
    status: 'created' | 'updated' | 'skipped' | 'error';
    message?: string;
  }>;
}

export async function bulkImportCustomers(rows: BulkImportCustomerRow[], updateExisting = false) {
  return authRequest<BulkImportResult>('/admin/customers/bulk-import', {
    method: 'POST',
    body: JSON.stringify({ rows, update_existing: updateExisting }),
  });
}

export interface EmbroideryJob {
  id: number;
  name: string;
  notes: string | null;
  status: 'artwork_received' | 'sent_to_digitizer' | 'dst_ready' | 'in_production' | 'completed' | 'cancelled';
  source_image_url: string | null;
  vector_svg_url: string | null;
  dst_file_url: string | null;
  colors: number | null;
  digitizer: string | null;
  cost: number | string | null;
  quote_id: number | null;
  customer_id: number | null;
  customer_name?: string | null;
  customer_email?: string | null;
  created_at: string;
  updated_at: string;
}

// ── Embroidery quote requests (customer path) ──────────────────────────────

export interface EmbroideryRequest {
  id: number;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  /** Null when the customer brought a stitch file instead of artwork. */
  artwork_url: string | null;
  desired_size: string;
  placement: string;
  placement_note: string | null;
  garment_mode: 'tsb' | 'own';
  garment_choice: string | null;
  notes: string | null;
  quantity: number;
  items: Array<{
    product_id: number | null;
    product_name: string | null;
    style_number: string | null;
    image_url: string | null;
    placement: string;
    placement_note: string | null;
    desired_size: string;
    color: string | null;
    sizes: Record<string, number> | null;
    quantity: number;
  }> | null;
  status: string;
  stitch_file_url: string | null;
  artwork_urls: string[] | null;
  design_count: number;
  stitch_file_name: string | null;
  /** Digitizer deliverables, indexed by design. */
  design_files: Array<{
    label?: string | null;
    pdf_url?: string;
    pdf_name?: string;
    dst_url?: string;
    dst_name?: string;
    stitch_count?: number;
    /** Production spec read off the digitizer's worksheet PDF on upload. */
    worksheet?: EmbroideryWorksheetSpec;
  } | null> | null;
  needs_digitizing: boolean;
  digitization_paid_at: string | null;
  stitch_count: number | null;
  garment_cents: number | null;
  quote_cents: number | null;
  quoted_at: string | null;
  embroidery_job_id: number | null;
  /** The quote this request was converted from, when there is one. */
  quote_id: number | null;
  created_at: string;
}

export async function fetchEmbroideryRequests(status?: string) {
  const qs = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
  return authRequest<EmbroideryRequest[]>(`/embroidery/requests${qs}`);
}

/** Embroidery requests converted from a quote — powers the quote drawer's inline embroidery section. */
export async function fetchEmbroideryRequestsByQuote(quoteId: number) {
  return authRequest<EmbroideryRequest[]>(`/embroidery/requests/by-quote/${quoteId}`);
}

export interface EmbroideryQuoteInput {
  shopService?: 'stitch' | 'polo' | 'cap';
  repeatLogo?: boolean;
  previewCents?: number;
  garmentCostCentsPerPiece?: number;
  stitchCount: number;
  quantity: number;
  garmentCentsPerPiece: number;
  /** Multi-garment requests: one entry per item, replaces garmentCentsPerPiece. */
  garments?: Array<{ label: string; centsPerPiece: number; costCentsPerPiece?: number; quantity: number }>;
  /** One entry per design — each with its own stitch count and run qty.
   *  estimated = not yet digitized; the line is labeled "(estimated)". */
  designs?: Array<{ label?: string; stitchCount: number; quantity: number; estimated?: boolean }>;
  rush: string;
  isCap?: boolean;
  capBack?: boolean;
  letteringLines?: number;
  personalizations?: Array<{ sizeInches: string; count: number; secondLine?: boolean }>;
  /** Admin-entered adjustments — label + whole cents, negative = discount. */
  extraLines?: Array<{ label: string; amountCents: number }>;
}

export interface EmbroideryPriceLine {
  key: string;
  label: string;
  costCents: number;
  retailCents: number;
}

export async function sendEmbroideryQuote(id: number, input: EmbroideryQuoteInput) {
  return authRequest<EmbroideryRequest>(`/embroidery/requests/${id}/quote`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** Production spec parsed from a digitizer's worksheet PDF. Every field is
 *  optional — an unreadable or unfamiliar worksheet leaves them null and the
 *  admin types the stitch count as before. */
export interface EmbroideryWorksheetSpec {
  source: string | null;
  design_name: string | null;
  title: string | null;
  stitch_count: number | null;
  colors: number | null;
  color_changes: number | null;
  stops: number | null;
  trims: number | null;
  appliques: number | null;
  machine_format: string | null;
  height_in: number | null;
  width_in: number | null;
  area_sq_in: number | null;
  extents_mm: { left: number | null; right: number | null; up: number | null; down: number | null } | null;
  max_stitch_mm: number | null;
  min_stitch_mm: number | null;
  max_jump_mm: number | null;
  thread_ft: number | null;
  bobbin_ft: number | null;
  colorway: string | null;
  stop_sequence: Array<{
    index: number;
    needle?: number;
    code: string | null;
    name: string | null;
    chart: string | null;
    stitches: number | null;
    thread_ft: number | null;
  }>;
  /** True when the worksheet itself printed only the first N stops ("More..."). */
  stop_sequence_truncated: boolean;
  thread_colors: string[];
  confidence: 'high' | 'low' | 'none';
  warnings: string[];
}

/** Attach digitizer deliverables (PDF profile and/or DST) to one design.
 *  Both are read for the stitch count; the response carries whatever was
 *  parsed plus any discrepancies worth a human's eyes. */
export async function uploadEmbroideryRequestFile(
  id: number,
  input: {
    designIndex: number;
    label?: string;
    pdfBase64?: string;
    pdfName?: string;
    dstBase64?: string;
    dstName?: string;
  },
) {
  return authRequest<{
    request: EmbroideryRequest;
    parsedStitchCount: number | null;
    worksheet: EmbroideryWorksheetSpec | null;
    notes: string[];
  }>(
    `/embroidery/requests/${id}/files`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

/** Same endpoint, dryRun — returns the breakdown without saving or emailing. */
export async function previewEmbroideryQuote(id: number, input: EmbroideryQuoteInput) {
  return authRequest<{ lines: EmbroideryPriceLine[]; totalCents: number; costCents: number }>(
    `/embroidery/requests/${id}/quote`,
    { method: 'POST', body: JSON.stringify({ ...input, dryRun: true }) },
  );
}

/** Fresh Stripe checkout for the digitization fee — the intake session
 *  expires after 24h, so unpaid requests need a re-mintable link. */
export async function createEmbroideryPaymentLink(id: number) {
  return authRequest<{ url: string; amountCents: number }>(
    `/embroidery/requests/${id}/payment-link`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export async function fetchEmbroideryJobs(opts: { status?: string; search?: string } = {}) {
  const p = new URLSearchParams();
  if (opts.status) p.set('status', opts.status);
  if (opts.search) p.set('search', opts.search);
  const qs = p.toString() ? `?${p}` : '';
  return authRequest<EmbroideryJob[]>(`/admin/embroidery-jobs${qs}`);
}

export async function createEmbroideryJob(input: {
  name: string;
  notes?: string;
  imageBase64: string;
  filename?: string;
  quote_id?: number | null;
  customer_id?: number | null;
  colors?: number | null;
}) {
  return authRequest<EmbroideryJob>('/admin/embroidery-jobs', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateEmbroideryJob(id: number, fields: Partial<EmbroideryJob>) {
  return authRequest<EmbroideryJob>(`/admin/embroidery-jobs/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(fields),
  });
}

export async function attachEmbroideryDst(id: number, dstBase64: string, filename?: string) {
  return authRequest<EmbroideryJob>(`/admin/embroidery-jobs/${id}/dst`, {
    method: 'POST',
    body: JSON.stringify({ dstBase64, filename }),
  });
}

export async function vectorizeEmbroideryJob(id: number, colors?: number) {
  return authRequest<EmbroideryJob>(`/admin/embroidery-jobs/${id}/vectorize`, {
    method: 'POST',
    body: JSON.stringify({ colors: colors || 1 }),
  });
}

export async function deleteEmbroideryJob(id: number) {
  return authRequest<{ deleted: true }>(`/admin/embroidery-jobs/${id}`, {
    method: 'DELETE',
  });
}

export interface Mockup {
  id: number;
  name: string | null;
  customer_id: number | null;
  customer_email: string | null;
  customer_name: string | null;
  quote_id: number | null;
  product_id: number | null;
  product_name: string | null;
  product_image_url: string | null;
  graphic_url: string | null;
  placement: { x: number; y: number; width: number; rotation?: number } | null;
  preview_image_url: string | null;
  // Every print location the studio can render. A mockup may have any
  // combination — back-only and sleeve-only designs are real orders.
  preview_image_url_back?: string | null;
  preview_image_url_sleeve?: string | null;
  preview_image_url_sleeve_left?: string | null;
  notes: string | null;
  status: 'draft' | 'sent' | 'approved' | 'rejected' | 'converted_to_quote';
  approve_token: string | null;
  created_at: string;
  updated_at: string;
}

export async function fetchMockup(id: number | string) {
  return authRequest<Mockup & { design_elements?: unknown; design_canvas_inches?: number; design_canvas_inches_h?: number }>(`/admin/mockups/${id}`);
}

export async function fetchMockups(opts: { status?: string; search?: string } = {}) {
  const p = new URLSearchParams();
  if (opts.status) p.set('status', opts.status);
  if (opts.search) p.set('search', opts.search);
  const qs = p.toString() ? `?${p}` : '';
  return authRequest<Mockup[]>(`/admin/mockups${qs}`);
}

// Mockup → TSB Direct product links + the store's live collection keys —
// powers the "✓ Added" state and inline collection picker on the admin
// Mockups grid.
export async function fetchTsbDirectPublishedMockupIds() {
  return authRequest<{
    store_id: number | null;
    mockup_ids: number[];
    products: Array<{ mockup_id: number; product_id: number; campaign_ref: string | null }>;
    collections: Array<{ key: string; count: number }>;
  }>('/admin/group-stores/published-mockup-ids');
}

export interface StudioMockup {
  id: number;
  name: string;
  product_name: string;
  product_ss_id: string | null;
  product_image: string | null;
  color_index: number | null;
  elements: unknown[];
  mockup_url: string | null;
  thumbnail: string | null;
  created_at: string;
  customer_name: string | null;
  customer_email: string | null;
}

export async function fetchStudioMockups() {
  return authRequest<StudioMockup[]>(`/admin/studio-mockups`);
}

export async function createMockup(input: Partial<Mockup>) {
  return authRequest<Mockup>('/admin/mockups', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateMockup(id: number, fields: Partial<Mockup>) {
  return authRequest<Mockup>(`/admin/mockups/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(fields),
  });
}

export async function sendMockupForApproval(id: number) {
  return authRequest<Mockup & { approve_url: string }>(`/admin/mockups/${id}/send`, {
    method: 'POST',
  });
}

export async function shareMockup(
  id: number,
  payload: { method: 'email' | 'sms'; to: string; message?: string | null },
) {
  return authRequest<Mockup & { approve_url: string; sent_to: string; method: 'email' | 'sms' }>(
    `/admin/mockups/${id}/share`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function convertMockupToQuote(id: number, data: { quantity?: number; sizes?: Record<string, number>; color?: string; print_areas?: string[] }) {
  return authRequest<{ mockup_id: number; quote: Quote }>(`/admin/mockups/${id}/convert-to-quote`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function deleteMockup(id: number) {
  return authRequest<{ deleted: true }>(`/admin/mockups/${id}`, {
    method: 'DELETE',
  });
}

export async function regenerateMockupPreview(id: number) {
  return authRequest<Mockup>(`/admin/mockups/${id}/regenerate-preview`, {
    method: 'POST',
  });
}

export async function backfillMockupPreviews() {
  return authRequest<{ candidates: number; succeeded: number; failed: number }>(
    '/admin/mockups/backfill-previews',
    { method: 'POST' },
  );
}

export async function fetchCustomerDesigns(search?: string) {
  const query = search ? `?search=${encodeURIComponent(search)}` : '';
  return authRequest<CustomerDesign[]>(`/admin/customer-designs${query}`);
}

export interface AdminDesignLibraryItem {
  id: number;
  name: string;
  description?: string;
  image_url: string;
  thumbnail_url?: string;
  tags?: string[];
  category?: string;
  created_at: string;
}

export async function fetchDesignsLibrary(search?: string) {
  const query = search ? `?search=${encodeURIComponent(search)}` : '';
  return authRequest<AdminDesignLibraryItem[]>(`/admin/designs-library${query}`);
}

export async function deleteQuote(id: string) {
  return authRequest<{ deleted: boolean }>(`/quotes/${id}`, { method: 'DELETE' });
}

export async function deleteDesign(id: string) {
  return authRequest<{ deleted: boolean }>(`/admin/designs/${id}`, { method: 'DELETE' });
}

export async function fetchOrders(status?: string, search?: string, sort?: string) {
  const params = new URLSearchParams();
  if (status && status !== 'all') params.set('status', status);
  if (search) params.set('search', search);
  if (sort) params.set('sort', sort);
  const query = params.toString() ? `?${params.toString()}` : '';
  return authRequest<Order[]>(`/admin/orders${query}`);
}

// Invoices
export interface InvoiceItem {
  description: string;
  quantity: number;
  unit_price: number;
  // 'fee' = a non-apparel charge (rush, art, delivery…) — same idea as a
  // quote's fee line. Skipped by the live S&S cost lookup and catalog
  // autocomplete; absent means product.
  item_type?: 'product' | 'fee';
  // Wholesale blank cost (live S&S) — display/margin only, never billed.
  cost?: number;
  weight_oz?: number;
  shipping_cost?: number;
  color?: string;
  size?: string;
}

export interface Invoice {
  id: string;
  invoice_number: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  customer_address: string | null;
  items: InvoiceItem[];
  subtotal: number;
  tax: number;
  shipping: number;
  discount: number;
  total: number;
  amount_paid: number;
  amount_due: number;
  notes: string | null;
  due_date: string | null;
  status: 'draft' | 'sent' | 'partial' | 'paid' | 'overdue' | 'cancelled';
  quote_id: string | null;
  archived_at?: string | null;
  archive_reason?: string | null;
  mockup_id: number | null;
  extra_mockups?: ExtraMockup[];
  /** Additional addresses copied on every customer-facing send. */
  cc_emails?: string[];
  mockup_preview_url: string | null;
  mockup_preview_url_back: string | null;
  mockup_preview_url_sleeve?: string | null;
  mockup_preview_url_sleeve_left?: string | null;
  payments: { amount: number; method: string; date: string }[];
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

/** One attached mockup, with every print location it carries. `front` can be
 *  null: a back-only or sleeve-only design is a real order. */
export type ExtraMockup = {
  mockup_id: number | null;
  front: string | null;
  back: string | null;
  sleeve?: string | null;
  sleeve_left?: string | null;
};

/** Customer-facing order number for an invoice's linked quote/order — the
 *  same "TSB-<id>" the emailed invoice prints. Null when the invoice stands
 *  alone (no quote behind it). */
export function orderNumber(quoteId: string | number | null | undefined): string | null {
  return quoteId == null || quoteId === '' ? null : `TSB-${quoteId}`;
}

export interface CreateInvoiceData {
  customer_name: string;
  /** Email or phone — the server needs at least one way to reach them. */
  customer_email: string;
  customer_phone?: string;
  cc_emails?: string[];
  customer_address?: string;
  items: InvoiceItem[];
  subtotal: number;
  tax: number;
  shipping: number;
  discount: number;
  total: number;
  notes?: string;
  due_date?: string;
  /** Linked order. null on update explicitly unlinks; undefined leaves it alone. */
  quote_id?: string | null;
  deposit_percent?: number;
  mockup_id?: number | null;
  extra_mockups?: ExtraMockup[];
}

export async function fetchInvoices(status?: string): Promise<Invoice[]> {
  const query = status && status !== 'all' ? `?status=${status}` : '';
  return authRequest<Invoice[]>(`/invoices${query}`);
}

export async function fetchInvoice(id: string): Promise<Invoice> {
  return authRequest<Invoice>(`/invoices/${id}`);
}

export async function createInvoice(data: CreateInvoiceData): Promise<Invoice> {
  return authRequest<Invoice>('/invoices', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateInvoice(id: string, data: Partial<CreateInvoiceData & { status: string }>): Promise<Invoice> {
  return authRequest<Invoice>(`/invoices/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function sendInvoice(id: string): Promise<Invoice> {
  return authRequest<Invoice>(`/invoices/${id}/send`, {
    method: 'POST',
  });
}

// Text the customer a link to the invoice page. Needs customer_phone on the
// invoice; the server 400s without one. Returns Twilio's message sid.
export async function sendInvoiceSms(id: string): Promise<{ sent: boolean; sid: string }> {
  return authRequest<{ sent: boolean; sid: string }>(`/invoices/${id}/send-sms`, {
    method: 'POST',
  });
}

// Hand back the order (quote) id behind an invoice, opening one if the
// invoice has none. Idempotent server-side.
export async function ensureInvoiceOrder(id: string): Promise<{ quote_id: number }> {
  return authRequest<{ quote_id: number }>(`/invoices/${id}/ensure-order`, {
    method: 'POST',
  });
}

// Mark the job behind an invoice ready for pickup.
//
// "Ready" is a property of the ORDER, not the invoice — the invoice only
// tracks money (sent / partial / paid). So this resolves the invoice to its
// order and marks that, which is what fires the customer email, SMS, push,
// and the balance-due link. Routing through updateQuoteStatus keeps exactly
// one copy of that behaviour on the server.
//
// Returns the order id so callers can name it in the confirmation.
export async function markInvoiceReadyForPickup(
  invoice: { id: string | number; quote_id?: number | string | null },
): Promise<number> {
  const quoteId = invoice.quote_id != null
    ? Number(invoice.quote_id)
    : (await ensureInvoiceOrder(String(invoice.id))).quote_id;
  await updateQuoteStatus(String(quoteId), 'ready');
  return Number(quoteId);
}

export async function recordPayment(id: string, data: { amount: number; method: string; overpay_ok?: boolean }): Promise<Invoice> {
  return authRequest<Invoice>(`/invoices/${id}/record-payment`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function deleteInvoice(id: string): Promise<{ deleted: boolean }> {
  return authRequest<{ deleted: boolean }>(`/invoices/${id}`, { method: 'DELETE' });
}

// Archive = "close this out without deleting it". The row leaves the normal
// invoice list and the order pipeline but keeps its history; the server has
// had these routes since the quote archive landed, the UI just never called
// them.
export async function archiveInvoice(id: string, reason = 'closed'): Promise<{ ok: boolean }> {
  return authRequest<{ ok: boolean }>(`/invoices/${id}/archive`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function unarchiveInvoice(id: string): Promise<{ ok: boolean }> {
  return authRequest<{ ok: boolean }>(`/invoices/${id}/unarchive`, { method: 'POST' });
}

// Blog
export interface BlogPost {
  id: string;
  slug: string;
  title: string;
  content: string;
  excerpt: string | null;
  cover_image: string | null;
  author: string;
  tags: string[];
  status: 'draft' | 'published';
  meta_title: string | null;
  meta_description: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export async function fetchBlogPosts(tag?: string): Promise<BlogPost[]> {
  const query = tag ? `?tag=${encodeURIComponent(tag)}` : '';
  return request<BlogPost[]>(`/blog${query}`);
}

export async function fetchBlogPost(slug: string): Promise<BlogPost> {
  return request<BlogPost>(`/blog/${slug}`);
}

export async function fetchAdminBlogPosts(): Promise<BlogPost[]> {
  return authRequest<BlogPost[]>('/blog/admin/all');
}

export async function createBlogPost(data: Partial<BlogPost>): Promise<BlogPost> {
  return authRequest<BlogPost>('/blog', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateBlogPost(id: string, data: Partial<BlogPost>): Promise<BlogPost> {
  return authRequest<BlogPost>(`/blog/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteBlogPost(id: string): Promise<{ deleted: boolean }> {
  return authRequest<{ deleted: boolean }>(`/blog/${id}`, { method: 'DELETE' });
}

export async function publishBlogPost(id: string): Promise<BlogPost> {
  return authRequest<BlogPost>(`/blog/${id}/publish`, { method: 'POST' });
}

// Local businesses (South Atlanta open-data discovery)
export interface LocalBusiness {
  id: number;
  name: string;
  business_type: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  latitude: number | null;
  longitude: number | null;
  opened_at: string | null;
  first_seen_at: string;
}

export interface LocalBusinessFilters {
  zip?: string;
  since?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export async function fetchLocalBusinesses(filters: LocalBusinessFilters = {}): Promise<{
  businesses: LocalBusiness[];
  limit: number;
  offset: number;
}> {
  const params = new URLSearchParams();
  if (filters.zip) params.set('zip', filters.zip);
  if (filters.since) params.set('since', filters.since);
  if (filters.q) params.set('q', filters.q);
  if (filters.limit !== undefined) params.set('limit', String(filters.limit));
  if (filters.offset !== undefined) params.set('offset', String(filters.offset));
  const qs = params.toString();
  return request(`/local-businesses${qs ? `?${qs}` : ''}`);
}

export async function fetchSouthAtlantaZips(): Promise<{ zips: string[] }> {
  return request('/local-businesses/zips');
}

// ---- Sales prospects (admin only) ------------------------------------------

export interface Prospect {
  id: number;
  tier: 'A' | 'B' | 'C';
  name: string;
  category: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  phone_confidence: string | null;
  google_rating: string | null;
  product_angle: string | null;
  notes: string | null;
  status: 'new' | 'contacted' | 'quoted' | 'won' | 'lost';
  contact_name: string | null;
  contact_email: string | null;
  outreach_notes: string | null;
  last_contacted_at: string | null;
}

export interface ProspectTotals {
  tier: 'A' | 'B' | 'C';
  status: Prospect['status'];
  n: number;
  with_phone: number;
}

export async function fetchProspects(filters: {
  tier?: string;
  status?: string;
  q?: string;
  hasPhone?: string;
} = {}): Promise<{ prospects: Prospect[]; totals: ProspectTotals[] }> {
  const params = new URLSearchParams();
  if (filters.tier) params.set('tier', filters.tier);
  if (filters.status) params.set('status', filters.status);
  if (filters.q) params.set('q', filters.q);
  if (filters.hasPhone) params.set('hasPhone', filters.hasPhone);
  const qs = params.toString();
  return authRequest(`/admin/prospects${qs ? `?${qs}` : ''}`);
}

export async function updateProspect(
  id: number,
  patch: Partial<Pick<Prospect,
    'tier' | 'status' | 'phone' | 'contact_name' | 'contact_email' | 'outreach_notes'>>
): Promise<{ prospect: Prospect }> {
  return authRequest(`/admin/prospects/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function createProspect(
  body: { name: string; tier?: string; category?: string; address?: string;
          city?: string; phone?: string; product_angle?: string; notes?: string }
): Promise<{ prospect: Prospect }> {
  return authRequest('/admin/prospects', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function deleteProspect(id: number): Promise<{ ok: boolean }> {
  return authRequest(`/admin/prospects/${id}`, { method: 'DELETE' });
}

export async function refreshLocalBusinesses(limit?: number): Promise<{
  fetched: number;
  inserted: number;
  updated: number;
  skipped: number;
}> {
  return authRequest('/local-businesses/refresh', {
    method: 'POST',
    body: JSON.stringify({ limit }),
  });
}

// Settings
export async function fetchSettings(): Promise<Record<string, string>> {
  return authRequest<Record<string, string>>('/admin/settings');
}

export async function updateSettings(settings: Record<string, string>): Promise<{ success: boolean }> {
  const token = localStorage.getItem('tsb_token') || localStorage.getItem('token');
  const res = await fetch(`${API_BASE}/admin/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(settings),
  });
  if (!res.ok) throw new Error('Failed to save settings');
  return res.json();
}

// ── Group Stores (TSB internal admin) ────────────────────────────────────
export interface GroupStoreSummary {
  id: number;
  slug: string;
  subdomain: string | null;
  name: string;
  status: string;
  owner_email: string;
  store_type?: 'franchise' | 'group' | 'business';
  fulfillment_mode: 'ship_only' | 'pickup_only' | 'both';
  is_fundraiser: boolean;
  created_at: string;
  brand_json: Record<string, unknown>;
  fundraiser_json: Record<string, unknown>;
  active_product_count: string | number;
  order_count: string | number;
  admin_count: string | number;
}

export interface GroupStoreDetail {
  store: GroupStoreSummary & {
    subdomain: string | null;
    pickup_location_json: Record<string, unknown>;
  };
  products: Array<{
    id: number; tsb_blank_ss_id: string; title: string; slug: string;
    retail_price_cents: number; blank_cost_cents: number | null;
    decoration_cost_cents: number | null; min_qty: number;
    is_active: boolean; opens_at: string | null; closes_at: string | null;
    cover_image: string | null; published_at: string;
    campaign_ref: string | null; description: string | null;
    variants_json: { sizes?: string[]; colors?: string[] } | null;
  }>;
  admins: Array<{
    id: number; email: string; name: string | null; role: string;
    created_at: string; last_login_at: string | null;
  }>;
}

export interface SsCatalogItem {
  ss_id: string; brand: string | null; name: string;
  category: string | null; base_cost: number | string | null;
  colors: string[]; sizes: string[]; image_url: string | null;
  description_html?: string | null;
}

export interface SsStyleDetail {
  ss_id: string;
  colors: Array<string | { name: string }>;
  sizes: string[];
  base_cost: number | string | null;
}

// Live-enriches a style whose products row is missing SKU-level data
// (colors/sizes/base cost); the server heals the row as a side effect.
export async function fetchSsStyleDetail(ssId: string) {
  return authRequest<SsStyleDetail>(`/admin/group-stores/ss-catalog/${encodeURIComponent(ssId)}/detail`);
}

export interface StoreCoupon {
  id: string; code: string; active: boolean;
  percent_off: number | null; amount_off_cents: number | null;
  times_redeemed: number; max_redemptions: number | null;
  expires_at: string | null;
}

export async function fetchGroupStoreCoupons(id: number) {
  return authRequest<{ coupons: StoreCoupon[] }>(`/admin/group-stores/${id}/coupons`);
}

export async function createGroupStoreCoupon(id: number, data: {
  code: string; percent_off?: number; amount_off_cents?: number;
  max_redemptions?: number; expires_at?: string;
}) {
  return authRequest<{ id: string; code: string }>(`/admin/group-stores/${id}/coupons`, {
    method: 'POST', body: JSON.stringify(data),
  });
}

export async function deactivateGroupStoreCoupon(id: number, promoId: string) {
  return authRequest<{ deactivated: boolean; code: string }>(
    `/admin/group-stores/${id}/coupons/${promoId}`, { method: 'DELETE' },
  );
}

export async function fetchGroupStores() {
  return authRequest<{ stores: GroupStoreSummary[] }>('/admin/group-stores/list');
}

export async function fetchGroupStore(id: number) {
  return authRequest<GroupStoreDetail>(`/admin/group-stores/${id}`);
}

// ── Post Office (EasyPost shipping desk) ─────────────────────────────
export interface PostOfficeAddress {
  name?: string; street1?: string; street2?: string;
  city?: string; state?: string; zip?: string; country?: string; phone?: string;
}

export interface PostOfficeQueueItem {
  subject_type: 'store_order' | 'quote';
  subject_id: number;
  created_at: string;
  label: string;
  items: string;
  customer: string | null;
  email: string | null;
  qty: number;
  status: string;
  address: PostOfficeAddress | null;
  due: string | null;
}

export interface Shipment {
  id: number;
  subject_type: string;
  subject_id: number | null;
  subject_label: string | null;
  easypost_shipment_id: string;
  tracking_code: string | null;
  carrier: string | null;
  service: string | null;
  rate_cents: number | null;
  insurance_cents: number;
  label_url: string | null;
  tracking_status: string | null;
  tracking_detail: string | null;
  est_delivery_date: string | null;
  delivered_at: string | null;
  scan_form_id: string | null;
  scan_form_url: string | null;
  to_name: string | null;
  to_address: PostOfficeAddress | null;
  weight_oz: string | null;
  status: string;
  refund_status: string | null;
  reference: string | null;
  created_at: string;
}

export interface Pickup {
  id: number; carrier: string | null; service: string | null; rate_cents: number | null;
  min_datetime: string; max_datetime: string; status: string | null;
  confirmation: string | null; shipment_ids: number[]; created_at: string;
}

export async function fetchShipQueue() {
  return authRequest<{ items: PostOfficeQueueItem[] }>('/admin/post-office/queue');
}

export async function verifyShipAddress(address: PostOfficeAddress) {
  return authRequest<{ verified: PostOfficeAddress | null; success: boolean | null; messages: string[] }>(
    '/admin/post-office/verify-address', { method: 'POST', body: JSON.stringify({ address }) },
  );
}

export async function fetchShipRates(body: {
  subject_type?: string; subject_id?: number; address?: PostOfficeAddress;
  weight_oz?: number; length?: number; width?: number; height?: number;
}) {
  return authRequest<{ shipmentId: string; weight_oz: number; to: PostOfficeAddress; rates: ShippingRate[] }>(
    '/admin/post-office/rates', { method: 'POST', body: JSON.stringify(body) },
  );
}

export async function buyShipLabel(body: {
  shipmentId: string; rateId: string; subject_type?: string; subject_id?: number;
  insurance?: number; reference?: string;
}) {
  return authRequest<Shipment>('/admin/post-office/buy', { method: 'POST', body: JSON.stringify(body) });
}

export async function buyCheapestLabels(items: Array<{ subject_type: string; subject_id: number }>, carrier?: string) {
  return authRequest<{ bought: number; failed: number; results: Array<{ subject_id: number; ok: boolean; error?: string }> }>(
    '/admin/post-office/buy-cheapest', { method: 'POST', body: JSON.stringify({ items, carrier }) },
  );
}

export async function fetchShipments(status = 'open') {
  return authRequest<{ shipments: Shipment[]; month: { spent_cents: number; live: number; refunded: number } }>(
    `/admin/post-office/shipments?status=${encodeURIComponent(status)}`,
  );
}

export async function refundShipment(id: number) {
  return authRequest<Shipment>(`/admin/post-office/shipments/${id}/refund`, { method: 'POST', body: '{}' });
}

export async function refreshTracking() {
  return authRequest<{ checked: number; updated: number }>('/admin/post-office/refresh-tracking', { method: 'POST', body: '{}' });
}

export async function createScanForm(shipment_ids: number[]) {
  return authRequest<{ id: string; url: string | null; shipments: number }>(
    '/admin/post-office/scan-form', { method: 'POST', body: JSON.stringify({ shipment_ids }) },
  );
}

export async function fetchPickups() {
  return authRequest<{ pickups: Pickup[] }>('/admin/post-office/pickups');
}

export async function schedulePickup(body: {
  shipment_ids: number[]; min_datetime: string; max_datetime: string; instructions?: string;
}) {
  return authRequest<Pickup>('/admin/post-office/pickups', { method: 'POST', body: JSON.stringify(body) });
}

export async function cancelPickup(id: number) {
  return authRequest<Pickup>(`/admin/post-office/pickups/${id}/cancel`, { method: 'POST', body: '{}' });
}

// ── Storefront orders (group / fundraiser store sales) ───────────────
export interface AdminStoreOrder {
  id: number;
  store_id: number;
  store_name: string;
  store_slug: string;
  buyer_email: string;
  status: 'paid' | 'printing' | 'shipped' | 'delivered' | 'refunded' | 'cancelled';
  fulfillment_type: string | null;
  is_bulk: boolean;
  subtotal_cents: number;
  shipping_cents: number;
  gross_total_cents: number;
  store_earnings_cents: number;
  tsb_earnings_cents: number;
  tsb_order_ref: string | null;
  created_at: string;
  tracking_number?: string | null;
  tracking_carrier?: string | null;
  shipped_at?: string | null;
  buyer_name?: string | null;
  buyer_phone?: string | null;
  shipping_address?: {
    name?: string | null; phone?: string | null;
    line1?: string | null; line2?: string | null;
    city?: string | null; state?: string | null;
    postal_code?: string | null; country?: string | null;
  } | null;
  lines: Array<{
    store_product_id: number;
    title: string;
    cover_image: string | null;
    qty: number;
    variant: Record<string, string> | null;
  }> | null;
}

export interface AdminStoreOrderDetail extends AdminStoreOrder {
  fulfillment_mode: 'ship_only' | 'pickup_only' | 'both';
  pickup_location_json: { name?: string; address_line1?: string; city?: string; state?: string; zip?: string } | null;
  brand_json: { logo_url?: string; primary_color?: string; footer_note?: string } | null;
  is_fundraiser: boolean;
  fundraiser_json: { headline?: string; description?: string } | null;
  shipping_label: string | null;
  tracking_number: string | null;
  tracking_carrier: string | null;
  label_url: string | null;
  shipped_at: string | null;
  shipped_email_sent_at: string | null;
  buyer_name: string | null;
  buyer_phone: string | null;
  lines: Array<{
    store_product_id: number;
    title: string;
    cover_image: string | null;
    qty: number;
    variant: Record<string, string> | null;
    retail_cents: number;
    store_earnings_cents: number;
  }> | null;
}

export async function fetchAdminStoreOrder(id: number) {
  return authRequest<AdminStoreOrderDetail>(`/admin/store-orders/${id}`);
}

/** status: 'open' (default — paid/printing), 'all', or one status. */
export async function fetchAdminStoreOrders(status = 'open') {
  return authRequest<{ orders: AdminStoreOrder[] }>(`/admin/store-orders?status=${encodeURIComponent(status)}`);
}

export async function updateStoreOrderStatus(id: number, status: AdminStoreOrder['status']) {
  return authRequest<{ id: number; status: string }>(`/admin/store-orders/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export async function setStoreOrderTracking(id: number, tracking_number: string, tracking_carrier?: string) {
  return authRequest<{ id: number; tracking_number: string | null }>(`/admin/store-orders/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ tracking_number, tracking_carrier }),
  });
}

export interface ShippingRate {
  id: string; carrier: string; service: string; rate: number; deliveryDays: number | null;
}

/** Live EasyPost rates for a store order, priced off its saved address. */
export async function fetchStoreOrderRates(id: number) {
  return authRequest<{ shipmentId: string; weight_oz: number; rates: ShippingRate[] }>(
    `/admin/store-orders/${id}/rates`, { method: 'POST', body: '{}' },
  );
}

export async function buyStoreOrderLabel(args: { shipmentId: string; rateId: string; storeOrderId: number }) {
  return authRequest<{ trackingNumber: string; trackingUrl: string; labelUrl: string; carrier: string; service: string; rate: string }>(
    '/shipping/buy', { method: 'POST', body: JSON.stringify(args) },
  );
}

// ── Store payouts (what TSB owes a fundraiser/group store) ───────────
export interface StorePayout {
  id: number;
  period_start: string;
  period_end: string;
  amount_cents: number;
  method: string;
  status: 'pending' | 'sent' | 'paid' | 'failed';
  reference: string | null;
  created_at: string;
  paid_at: string | null;
}

export interface StorePayoutSummary {
  balance_cents: number;
  payout_terms: { cadence?: string; method?: string; min_threshold_cents?: number } | null;
  payouts: StorePayout[];
}

export async function fetchStorePayouts(storeId: number) {
  return authRequest<StorePayoutSummary>(`/admin/store-payouts/store/${storeId}`);
}

/** Cut a payout for the current balance now, whatever the cadence says. */
export async function payStoreNow(storeId: number, method?: string) {
  return authRequest<{ payout_id: number; amount_cents: number; method: string }>(
    `/admin/store-payouts/store/${storeId}/pay-now`,
    { method: 'POST', body: JSON.stringify(method ? { method } : {}) },
  );
}

export async function markStorePayoutPaid(payoutId: number, reference: string) {
  return authRequest<StorePayout>(`/admin/store-payouts/${payoutId}/mark-paid`, {
    method: 'POST',
    body: JSON.stringify({ reference }),
  });
}

export async function markStorePayoutFailed(payoutId: number, reason: string) {
  return authRequest<StorePayout>(`/admin/store-payouts/${payoutId}/mark-failed`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function createGroupStore(data: {
  slug: string; name: string; owner_email: string;
  store_type?: 'group' | 'business';
  subdomain?: string;
  brand_json?: Record<string, unknown>;
  fulfillment_mode?: 'ship_only' | 'pickup_only' | 'both';
  pickup_location_json?: Record<string, unknown>;
  is_fundraiser?: boolean;
  fundraiser_json?: Record<string, unknown>;
  initial_admin?: { email: string; name?: string; role?: 'viewer' | 'bulk_buyer' | 'owner' };
}) {
  return authRequest<GroupStoreSummary>('/admin/group-stores', {
    method: 'POST', body: JSON.stringify(data),
  });
}

/** Email the store owner the branded "your store is live" announcement. */
export async function sendGroupStoreLaunchEmail(id: number, data?: { to_email?: string; to_name?: string }) {
  return authRequest<{ sent: boolean; to: string }>(`/admin/group-stores/${id}/send-launch-email`, {
    method: 'POST', body: JSON.stringify(data ?? {}),
  });
}

export async function updateGroupStore(id: number, data: Record<string, unknown>) {
  return authRequest<GroupStoreSummary>(`/admin/group-stores/${id}`, {
    method: 'PATCH', body: JSON.stringify(data),
  });
}

/** Permanently delete a group store. Rejects with 409 if it has any
 *  financial history — retire it with `updateGroupStore(id, {status:'off'})`
 *  instead. Returns the GleeWorld tenant slug when the store was linked,
 *  so the caller can warn that the link needs clearing on that side. */
export async function deleteGroupStore(id: number) {
  return authRequest<{
    deleted: true; slug: string; name: string;
    gleeworld_tenant_slug: string | null;
  }>(`/admin/group-stores/${id}`, { method: 'DELETE' });
}

export async function addGroupStoreProduct(id: number, data: {
  tsb_blank_ss_id: string; title: string; slug: string;
  retail_price_cents: number;
  description?: string; cover_image?: string;
  variants?: { sizes?: string[]; colors?: string[] };
  blank_cost_cents?: number; decoration_cost_cents?: number;
  min_qty?: number; opens_at?: string; closes_at?: string;
  campaign_ref?: string;
}) {
  return authRequest(`/admin/group-stores/${id}/products`, {
    method: 'POST', body: JSON.stringify(data),
  });
}

export async function setGroupStoreProductActive(id: number, productId: number, isActive: boolean) {
  return authRequest<{ id: number; title: string; is_active: boolean }>(
    `/admin/group-stores/${id}/products/${productId}`,
    { method: 'PATCH', body: JSON.stringify({ is_active: isActive }) },
  );
}

// Hard-deletes an unsold product; the server deactivates instead when
// the product appears in any order's frozen split snapshot.
export async function deleteGroupStoreProduct(id: number, productId: number) {
  return authRequest<{ deleted: boolean; deactivated: boolean; title: string }>(
    `/admin/group-stores/${id}/products/${productId}`,
    { method: 'DELETE' },
  );
}

export async function searchSsCatalog(q: string, brand?: string) {
  const params = new URLSearchParams();
  if (q)     params.set('q', q);
  if (brand) params.set('brand', brand);
  return authRequest<{ source: string; results: SsCatalogItem[] }>(
    `/admin/group-stores/ss-catalog?${params.toString()}`,
  );
}

export interface MockupCatalogItem {
  id: number;
  name: string | null;
  status: string;
  customer_name: string | null;
  customer_email: string | null;
  product_id: number | null;
  product_name: string | null;
  product_image_url: string | null;
  preview_image_url: string | null;
  graphic_url: string | null;
  created_at: string;
  product_ss_id: string | null;
  product_base_price: number | string | null;
  product_colors: string[] | null;
  product_sizes: string[] | null;
}

export async function fetchGroupStoreMockups(q?: string) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return authRequest<{ mockups: MockupCatalogItem[] }>(
    `/admin/group-stores/mockups${suffix}`,
  );
}

export async function addGroupStoreProductFromMockup(id: number, data: {
  mockup_id: number;
  title: string;
  slug: string;
  retail_price_cents: number;
  decoration_cost_cents?: number;
  min_qty?: number;
  description?: string;
  opens_at?: string;
  closes_at?: string;
  category?: string;
}) {
  return authRequest(`/admin/group-stores/${id}/products/from-mockup`, {
    method: 'POST', body: JSON.stringify(data),
  });
}

export async function addGroupStoreAdmin(id: number, data: { email: string; name?: string; role?: string }) {
  return authRequest(`/admin/group-stores/${id}/admins`, {
    method: 'POST', body: JSON.stringify(data),
  });
}

export async function removeGroupStoreAdmin(id: number, adminId: number) {
  return authRequest(`/admin/group-stores/${id}/admins/${adminId}`, {
    method: 'DELETE',
  });
}

// Upload a store product mockup image to DO Spaces via the admin API.
// `file` is a browser File (from <input type="file"> / drop event);
// returns the public URL.
export async function uploadGroupStoreMockup(file: File, storeSlug: string): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
  const res = await authRequest<{ url: string }>('/admin/group-stores/upload-mockup', {
    method: 'POST',
    body: JSON.stringify({ data_url: dataUrl, filename: file.name, store_slug: storeSlug }),
  });
  return res.url;
}

export async function updateGroupStoreProduct(id: number, productId: number, data: Record<string, unknown>) {
  return authRequest(`/admin/group-stores/${id}/products/${productId}`, {
    method: 'PATCH', body: JSON.stringify(data),
  });
}

// Design drafts — tenant-submitted designs awaiting TSB review.
export interface DesignDraft {
  id: number;
  name: string;
  image_url: string;
  notes: string | null;
  status: 'pending' | 'approved' | 'rejected';
  review_notes: string | null;
  reviewed_at: string | null;
  reviewed_by_email: string | null;
  approved_product_id: number | null;
  submitted_by_email: string | null;
  tsb_blank_ss_id: string | null;
  created_at: string;
  updated_at: string;
}

export async function fetchGroupStoreDesignDrafts(
  id: number, status: 'pending' | 'approved' | 'rejected' | 'all' = 'pending',
) {
  return authRequest<{ drafts: DesignDraft[] }>(
    `/admin/group-stores/${id}/design-drafts?status=${status}`,
  );
}

export async function approveGroupStoreDesignDraft(
  id: number, draftId: number, data: {
    tsb_blank_ss_id: string;
    retail_price_cents: number;
    title?: string; slug?: string; description?: string;
    min_qty?: number;
    blank_cost_cents?: number; decoration_cost_cents?: number;
    opens_at?: string; closes_at?: string;
    review_notes?: string;
  },
) {
  return authRequest<{ draft_id: number; product: { id: number; slug: string; title: string } }>(
    `/admin/group-stores/${id}/design-drafts/${draftId}/approve`,
    { method: 'POST', body: JSON.stringify(data) },
  );
}

export async function rejectGroupStoreDesignDraft(
  id: number, draftId: number, review_notes?: string,
) {
  return authRequest(
    `/admin/group-stores/${id}/design-drafts/${draftId}/reject`,
    { method: 'POST', body: JSON.stringify({ review_notes }) },
  );
}

// ── Shelf stock ───────────────────────────────────────────────────────────
// What's physically on the shelf in Fairburn. Not an inventory system — see
// server/migrations/shelf_stock_v1.sql for why this is its own table and not
// a column on products.

export type ShelfStock = {
  id: number;
  product_id: number | null;
  style_name: string;
  color: string;
  size: string;
  qty: number;
  note: string | null;
  created_at: string;
  updated_at: string;
};

export async function fetchShelfStock() {
  return authRequest<ShelfStock[]>('/shelf-stock');
}

/** Totals per catalogue product, for the "On hand" figure in the product list. */
export async function fetchShelfStockSummary() {
  return authRequest<Record<string, number>>('/shelf-stock/summary');
}

/** "Can I pull this off the shelf?", asked while quoting. */
export async function matchShelfStock(style: string, size?: string) {
  const params = new URLSearchParams({ style });
  if (size) params.set('size', size);
  return authRequest<ShelfStock[]>(`/shelf-stock/match?${params}`);
}

export async function saveShelfStock(data: {
  style_name: string; color?: string; size?: string; qty: number;
  note?: string; product_id?: number | null;
}) {
  return authRequest<ShelfStock>('/shelf-stock', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateShelfStock(id: number, data: Partial<Pick<ShelfStock, 'qty' | 'note' | 'color' | 'size' | 'style_name'>>) {
  return authRequest<ShelfStock>(`/shelf-stock/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

export async function deleteShelfStock(id: number) {
  return authRequest<{ ok: true }>(`/shelf-stock/${id}`, { method: 'DELETE' });
}

/* ── Christmas gift signups ───────────────────────────────────────────────
   The 2026 customer-gift mail-out: /christmas-gift collects addresses, the
   admin "Christmas Gifts" section works the list and marks gifts shipped. */

export interface GiftSignup {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  address_line1: string;
  address_line2: string | null;
  city: string;
  state: string;
  zip: string;
  country: string;
  is_po_box: boolean;
  shirt_size: string | null;
  notes: string | null;
  status: 'new' | 'shipped' | 'skipped';
  shipped_at: string | null;
  tracking_code: string | null;
  source: string | null;
  created_at: string;
  has_account: boolean;
  paid_orders: number;
}

export async function fetchGiftSignups(params?: { status?: string; search?: string }) {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.search) qs.set('search', params.search);
  const suffix = qs.toString() ? `?${qs}` : '';
  return authRequest<{ signups: GiftSignup[]; counts: Record<string, number> }>(
    `/admin/gift-signups${suffix}`,
  );
}

export async function updateGiftSignup(
  id: number,
  data: { status?: GiftSignup['status']; tracking_code?: string; notes?: string },
) {
  return authRequest<GiftSignup>(`/admin/gift-signups/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

export async function deleteGiftSignup(id: number) {
  return authRequest<{ ok: true }>(`/admin/gift-signups/${id}`, { method: 'DELETE' });
}

/** CSV of the whole list. Fetched (not linked) because the endpoint needs
 *  the admin bearer token, which a plain <a href> can't send. */
export async function downloadGiftSignupsCsv() {
  const res = await fetch('/api/admin/gift-signups/export.csv', { headers: getAuthHeaders() });
  if (!res.ok) throw new Error('Could not export the gift list');
  return res.blob();
}

/* ── Quote Agent ──────────────────────────────────────────────────────────
 * Daily triage of inbound quote-request email. Everything here is admin-only
 * and read/decide: the agent never emails a customer, so `approveQuoteAgentRequest`
 * is the only call in this group that reaches one.
 */

export interface QuoteAgentLine {
  description: string;
  priced: boolean;
  reason?: string;
  quantity?: number;
  garment?: string;
  quality_tier?: string;
  method?: string;
  num_locations?: number;
  colors_per_location?: number;
  per_shirt?: number;
  total?: number;
  turnaround_days?: number;
}

export interface QuoteAgentComparisonEntry {
  competitor: string;
  garment: string;
  note?: string | null;
  their_unit: number;
  their_quantity: number;
  delta_unit: number;
  delta_pct: number;
  same_quantity: boolean;
  source: string;
  source_url?: string | null;
  captured_at: string;
  stale: boolean;
  age_days: number;
}

export interface QuoteAgentComparison {
  available: boolean;
  reason?: string;
  method?: string;
  quantity?: number;
  tsb_unit?: number;
  entries?: QuoteAgentComparisonEntry[];
  cheaper_than?: number;
  of_total?: number;
  verdict?: 'under_all' | 'over_all' | 'mixed';
  best_competitor_unit?: number;
  gap_to_cheapest?: number;
  any_stale?: boolean;
  survey_due?: string[];
}

export interface QuoteAgentRequest {
  id: number;
  mail_id: number | null;
  customer_name: string | null;
  customer_email: string;
  customer_phone: string | null;
  subject: string | null;
  status: 'pending' | 'approved' | 'declined' | 'skipped';
  fit_verdict: 'fits' | 'review' | 'out_of_scope' | null;
  fit_reason: string | null;
  category: string | null;
  parsed: {
    customer_name?: string | null;
    organization?: string | null;
    category?: string;
    needed_by?: string | null;
    event?: string | null;
    items?: Array<{ quantity: number | null; description: string }>;
    open_questions?: string[];
  };
  draft_quote: {
    lines?: QuoteAgentLine[];
    assumptions?: string[];
    all_priced?: boolean;
    any_priced?: boolean;
    total?: number;
    quantity?: number;
    per_shirt?: number;
    turnaround_days?: number | null;
  };
  open_questions: string[];
  competitor: QuoteAgentComparison;
  invoice_id: number | null;
  draft_reply: string | null;
  include_comparison: boolean;
  error: string | null;
  triaged_at: string;
  decided_at: string | null;
  sent_at: string | null;
  body_text?: string | null;
  snippet?: string | null;
  msg_date?: string | null;
}

export interface QuoteAgentSettings {
  enabled: boolean;
  auto_send_enabled: boolean;
  auto_send_max_total: string | number;
  auto_acknowledge: boolean;
  digest_hour_utc: number;
  digest_to: string | null;
  comparison_in_customer_email: boolean;
}

export interface CompetitorBenchmarkRow {
  competitor: string;
  spec_key: string;
  method: string;
  garment: string;
  quantity: number;
  unit_price: string | number;
  source: string;
  source_url: string | null;
  captured_at: string;
}

export interface QuoteAgentMailboxHealth {
  newest_inbound_at: string | null;
  /** True when no inbound mail has landed in 48h — almost always a broken sync. */
  stale: boolean;
  stale_days: number | null;
}

export async function fetchQuoteAgentRequests(status = 'pending') {
  return authRequest<{
    requests: QuoteAgentRequest[];
    counts: Record<string, number>;
    mailbox: QuoteAgentMailboxHealth;
  }>(`/admin/quote-agent?status=${encodeURIComponent(status)}`);
}

export async function fetchQuoteAgentSettings() {
  return authRequest<QuoteAgentSettings>('/admin/quote-agent/settings');
}

export async function updateQuoteAgentSettings(patch: Partial<QuoteAgentSettings>) {
  return authRequest<QuoteAgentSettings>('/admin/quote-agent/settings', {
    method: 'PUT',
    body: JSON.stringify(patch),
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * "Check the mailbox now" rather than waiting for the daily run.
 * Pass a wide `lookbackDays` to sweep a backlog after a mailbox outage —
 * the default window is deliberately short and would skip older mail.
 */
export async function runQuoteAgentNow(opts?: { lookbackDays?: number; limit?: number }) {
  return authRequest<{
    triaged: number; skipped: number; failed: number;
    disabled?: boolean; reason?: string;
    lookback_days?: number; examined?: number;
    /** True when the per-run limit was hit — run it again, more mail remains. */
    more_available?: boolean;
  }>('/admin/quote-agent/run', {
    method: 'POST',
    body: JSON.stringify(opts ?? {}),
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function updateQuoteAgentRequest(
  id: number,
  patch: { draft_reply?: string; include_comparison?: boolean; customer_name?: string; customer_phone?: string },
) {
  return authRequest<QuoteAgentRequest>(`/admin/quote-agent/${id}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Approve: creates the invoice and (unless send:false) emails the branded
 * quote to the customer. This is the ONE call here that a customer sees.
 */
export async function approveQuoteAgentRequest(id: number, opts?: { send?: boolean }) {
  return authRequest<{ invoice_id: number; invoice_number: string; sent: boolean; to?: string; error?: string }>(
    `/admin/quote-agent/${id}/approve`,
    {
      method: 'POST',
      body: JSON.stringify({ send: opts?.send !== false }),
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

/** Filing only — the customer is not emailed. */
export async function declineQuoteAgentRequest(id: number) {
  return authRequest<{ id: number; status: string }>(`/admin/quote-agent/${id}/decline`, {
    method: 'POST',
  });
}

export async function fetchCompetitorBenchmarks() {
  return authRequest<{ rows: CompetitorBenchmarkRow[]; live_collection_enabled: boolean }>(
    '/admin/quote-agent/benchmarks',
  );
}

export async function runCompetitorBenchmarks() {
  return authRequest<{ captured: number; failed: number; skipped: number }>(
    '/admin/quote-agent/benchmarks/run',
    { method: 'POST' },
  );
}

// ─── 3D-printed keychain (/admin/keychain-printer) ──────────────────────
export interface KeychainQr { text: string; size: number; version: number; moduleMm: number; rows: string[] }
export interface KeychainJob {
  id: number; name: string; qr_text: string;
  status: 'queued' | 'building' | 'printing' | 'done' | 'failed' | 'cancelled' | 'expired';
  detail: string | null; progress: number | null;
  mode: 'print' | 'file'; style: '2027' | 'sold-key' | 'africa-ticket'; has_file: boolean;
  /** Which printer it is for, or ran on. Null on jobs queued before there were two. */
  printer_slug: string | null;
  created_at: string; updated_at: string; finished_at: string | null;
}
export interface KeychainPrinterLink {
  /** Stable id jobs are addressed to: 'k1max', 'k2'. */
  slug: string; label: string;
  linked: boolean; online: boolean; lastSeenAt: string | null;
  printer: { reachable: boolean; busy: boolean; state: number | null; progress: number | null; file: string | null } | null;
}

export async function fetchKeychainQr(text: string) {
  return authRequest<KeychainQr>(`/admin/keychain-printer/qr?text=${encodeURIComponent(text)}`);
}

export async function fetchKeychainPrinter() {
  return authRequest<{
    printers: KeychainPrinterLink[];
    /** @deprecated pre-multi-printer shape; read `printers`. */
    link: KeychainPrinterLink | null;
    jobs: KeychainJob[];
    queueTtlMinutes: number;
  }>('/admin/keychain-printer');
}

export async function printKeychain(data: { name: string; qrText: string; colors: Record<string, string>; confirmed: boolean; mode?: 'print' | 'file'; style?: '2027' | 'sold-key' | 'africa-ticket'; printer?: string }) {
  return authRequest<{ job: KeychainJob }>('/admin/keychain-printer/jobs', { method: 'POST', body: JSON.stringify(data) });
}

export async function cancelKeychainJob(id: number) {
  return authRequest<{ ok: true }>(`/admin/keychain-printer/jobs/${id}/cancel`, { method: 'POST' });
}

export async function linkKeychainPrinter(pairingCode: string, printer?: string) {
  return authRequest<{ ok: true; printer: string }>('/admin/keychain-printer/link', { method: 'POST', body: JSON.stringify({ pairingCode, printer }) });
}

/** Download the zip the shop Mac built for a job (needs the admin token, so it can't be a plain link). */
export async function downloadKeychainFile(id: number) {
  const res = await fetch(`${API_BASE}/admin/keychain-printer/jobs/${id}/file`, { headers: getAuthHeaders() });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Download failed' }));
    throw new Error((err as { error?: string }).error ?? 'Download failed');
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `keychain-${id}.zip`;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ─── 2027 Thank You Gift keychain, store product (/thank-you-gift) ──────
export interface KeychainGiftStatus { email: string; pastCustomer: boolean; claimed: boolean; freeAvailable: boolean }
export interface KeychainOrder {
  id: number; status: 'pending' | 'paid' | 'done' | 'cancelled';
  customer_email: string; customer_name: string | null;
  version: 'tap' | 'airtag'; style: '2027' | 'sold-key' | 'africa-ticket';
  name: string; qr_text: string; colors: Record<'top' | 'face' | 'middle' | 'back', string>;
  qty: number; free_units: number; coupon_units: number; unit_price_cents: number;
  delivery: 'pickup' | 'ship'; shipping_cents: number; total_cents: number;
  shipping_address: { line1?: string; line2?: string; city?: string; state?: string; postal_code?: string } | null;
  created_at: string;
}

export async function fetchStoreKeychainQr(text: string) {
  return request<KeychainQr>(`/keychain-store/qr?text=${encodeURIComponent(text)}`);
}

export async function fetchKeychainGiftStatus() {
  return authRequest<KeychainGiftStatus>('/keychain-store/me');
}

export async function checkoutKeychain(data: {
  version: 'tap' | 'airtag'; style: string; name: string; qrText: string; colors: Record<string, string>;
  qty: number; delivery: 'pickup' | 'ship'; email?: string; expectFree?: boolean; code?: string;
}) {
  return request<{ ordered?: true; checkoutUrl?: string; orderId: number }>('/keychain-store/checkout', {
    method: 'POST', headers: getAuthHeaders(), body: JSON.stringify(data),
  });
}

export async function fetchKeychainOrders() {
  return authRequest<{ orders: KeychainOrder[] }>('/admin/keychain-orders');
}

export async function setKeychainOrderStatus(id: number, status: 'paid' | 'done' | 'cancelled') {
  return authRequest<KeychainOrder>(`/admin/keychain-orders/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
}

/** Check the private coupon code: 'one' = one tap keychain free, 'all' = whole order (admins). */
export async function checkKeychainCoupon(code: string) {
  return authRequest<{ mode: 'one' | 'all' }>('/keychain-store/coupon', { method: 'POST', body: JSON.stringify({ code }) });
}

export async function fetchKeychainCoupon() {
  return authRequest<{ code: string }>('/admin/keychain-orders/coupon');
}

export async function saveKeychainCoupon(code: string) {
  return authRequest<{ code: string }>('/admin/keychain-orders/coupon', { method: 'PUT', body: JSON.stringify({ code }) });
}
