import { useState, useEffect, useRef, useMemo, type FormEvent } from 'react';
import EmbroideryRequestsPanel from '@/components/admin/EmbroideryRequestsPanel';
import { QuoteEmbroiderySection } from '@/components/admin/EmbroideryQuoteForm';
import { toast } from 'sonner';
import { AddressAutocompleteInput, AddressVerify } from '@/components/AddressAutocomplete';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Image as ImageIcon,
  LayoutDashboard,
  FileText,
  Package,
  FolderTree,
  FolderOpen,
  Settings,
  ArrowLeft,
  LogOut,
  RefreshCw,
  Search,
  ChevronDown,
  Loader2,
  ClipboardList,
  Layers,
  Plus,
  Trash2,
  Palette,
  Users,
  ExternalLink,
  Download,
  Eye,
  X,
  DollarSign,
  Calculator,
  Send,
  Receipt,
  PenSquare,
  Sparkles,
  Type,
  Edit3,
  Upload,
  GalleryHorizontal,
  Gift,
  Truck,
  Home,
  CircleDot,
  Archive,
  Store,
  ShoppingBag,
  Target,
  Mail,
  MessageSquare,
  Copy,
  Check,
  Printer,
  Gem,
  Boxes,
  Bot,
} from 'lucide-react';
import { QUOTE_MARKUP } from '@/lib/pricing';
import QuickBillModal from '@/components/admin/QuickBillModal';
import {
  fetchQuotes,
  fetchGangSheetOrders,
  fetchAdminStoreOrders,
  updateQuoteStatus,
  updateQuoteDueDate,
  fetchSmsThread,
  fetchSmsInbox,
  fetchSmsUnreadCount,
  sendCustomerSms,
  setQuoteProductionStep,
  fetchAdminProducts,
  fetchCategories,
  createCategory,
  deleteCategory,
  syncProducts,
  fetchCustomers,
  fetchSsStyleDetail,
  fetchCustomer,
  fetchCustomerDesigns,
  fetchDesignsLibrary,
  fetchOrders,
  deleteDesign,
  deleteQuote,
  sendQuotePrice,
  fetchSettings,
  updateSettings,
  type Quote,
  type GangSheetOrder,
  type AdminStoreOrder,
  type Product,
  type Category,
  type Customer,
  // type CustomerDetail,
  type CustomerDesign,
  type Order,
  type SendQuotePricePayload,
  type Invoice,
  type InvoiceItem,
  type CreateInvoiceData,
  type PriceBreakdown,
  type OrderMoney,
  orderNumber,
  fetchInvoices,
  fetchInvoice,
  fetchCustomProducts,
  type CustomProduct,
  createInvoice,
  updateInvoice,
  sendInvoice,
  sendInvoiceSms,
  deleteInvoice,
  archiveInvoice,
  recordPayment,
  type BlogPost,
  fetchAdminBlogPosts,
  createBlogPost,
  updateBlogPost,
  deleteBlogPost,
  publishBlogPost,
  sendBalanceRequest,
  notifyQuoteUpdate,
  calculateQuotePrice,
  bulkImportCustomers,
  fetchEmbroideryJobs,
  fetchEmbroideryRequestsByQuote,
  createEmbroideryJob,
  updateEmbroideryJob,
  attachEmbroideryDst,
  vectorizeEmbroideryJob,
  deleteEmbroideryJob,
  type EmbroideryJob,
  fetchMockups,
  fetchTsbDirectPublishedMockupIds,
  updateGroupStoreProduct,
  createMockup,
  updateMockup,
  shareMockup,
  convertMockupToQuote,
  deleteMockup,
  regenerateMockupPreview,
  backfillMockupPreviews,
  type Mockup,
  updateAdminNotes,
  fetchAdminCounts,
  fetchQuote,
  attachMockupToQuote,
  sendQuoteMockupForApproval,
  fetchQuoteArchiveAnalytics,
  fetchNonBuyingCustomers,
  matchShelfStock,
} from '@/lib/api';

/** A row in the dashboard's combined list: a quote, or a gang sheet order.
 *  Tagged rather than coerced into one shape — a gang sheet has no quantity,
 *  no date_needed and no quote actions, and pretending otherwise is how the
 *  Actions menu would end up offering to price something already paid for. */
type DashboardRow =
  | { kind: 'quote'; at: number; quote: Quote }
  | { kind: 'gangsheet'; at: number; order: GangSheetOrder }
  | { kind: 'invoice'; at: number; invoice: Invoice }
  | { kind: 'storeorder'; at: number; order: AdminStoreOrder };

/** A storefront sale has no customer-entered deadline, so its clock is the
 *  standard print turnaround from the day it was paid — the same number the
 *  ops dashboard uses for these rows (server/routes/admin.js). */
const STORE_ORDER_TURNAROUND_DAYS = 10;
const storeOrderDue = (o: AdminStoreOrder) => {
  const d = new Date(o.created_at);
  if (isNaN(d.getTime())) return null;
  d.setDate(d.getDate() + STORE_ORDER_TURNAROUND_DAYS);
  return d.toISOString();
};
const storeOrderQty = (o: AdminStoreOrder) =>
  (o.lines ?? []).reduce((s, l) => s + (Number(l.qty) || 0), 0);
const storeOrderTitle = (o: AdminStoreOrder) =>
  (o.lines ?? []).map((l) => l.title).filter(Boolean).join(' + ')
  || `${o.store_name} order`;
/** Handed over or dead — these sink to the bottom of the pipeline list. */
const storeOrderIsDone = (status: AdminStoreOrder['status']) =>
  status === 'shipped' || status === 'delivered' || status === 'refunded' || status === 'cancelled';
import PromoManager from '@/components/admin/PromoManager';
import InstantQuotePricingAdmin from '@/components/admin/InstantQuotePricingAdmin';
import DesignWorkspace from '@/components/admin/DesignWorkspace';
import { CustomFontsAdmin } from './admin/CustomFontsAdmin';
import CampaignsAdmin from '@/components/admin/CampaignsAdmin';
import NewslettersAdmin from '@/components/admin/NewslettersAdmin';
import ChristmasGiftsAdmin from '@/components/admin/ChristmasGiftsAdmin';
import ProspectsAdmin from '@/components/admin/ProspectsAdmin';
import ProductDetailModal from '@/components/admin/ProductDetailModal';
import HeroSlidesAdmin from '@/components/admin/HeroSlidesAdmin';
import QuoteItemsEditor, { FEE_PRESETS } from '@/components/admin/QuoteItemsEditor';
import OpsDashboard from '@/components/admin/OpsDashboard';
import ShopStatusCard from '@/components/admin/ShopStatusCard';
import type { ExtraMockup } from '@/lib/api';
import { dismissOnBackdrop } from '@/lib/dismissOnBackdrop';
import { printQuotePackingSlip } from '@/lib/quotePackingSlip';
import { PAYMENT_METHODS, paymentMethodLabel } from '@/lib/paymentMethods';
import QuoteCustomerEditor from '@/components/admin/QuoteCustomerEditor';
import PurchasingAdmin from '@/components/admin/PurchasingAdmin';
import ShipLabelModal from '@/components/admin/ShipLabelModal';
import JdsAdmin from '@/components/admin/JdsAdmin';
import MailAdmin from '@/components/admin/MailAdmin';
import QuoteAgentAdmin from '@/components/admin/QuoteAgentAdmin';
import ArtLibraryAdmin from '@/components/admin/ArtLibraryAdmin';
import ShelfStockAdmin from '@/components/admin/ShelfStockAdmin';
import RhinestoneAdmin from '@/components/admin/RhinestoneAdmin';
import { classifyQuote, draftReply, suggestPrice, type QuoteTriage, type DraftReply, type PriceSuggestion } from '@/services/deepseek';

type Section = 'dashboard' | 'quotes' | 'products' | 'shelf-stock' | 'art-library' | 'categories' | 'designs' | 'customers' | 'orders' | 'invoices' | 'blog' | 'pricing' | 'instant-quote-pricing' | 'promotions' | 'workspace' | 'gangsheet' | 'embroidery' | 'mockups' | 'fonts' | 'campaigns' | 'newsletters' | 'christmas-gifts' | 'hero-slides' | 'prospects' | 'purchasing' | 'jds' | 'bling' | 'mail' | 'quote-agent' | 'texts' | 'settings';
const VALID_SECTIONS: Section[] = ['dashboard', 'quotes', 'products', 'shelf-stock', 'art-library', 'categories', 'designs', 'customers', 'orders', 'invoices', 'blog', 'pricing', 'instant-quote-pricing', 'promotions', 'workspace', 'gangsheet', 'embroidery', 'mockups', 'fonts', 'campaigns', 'newsletters', 'christmas-gifts', 'hero-slides', 'prospects', 'purchasing', 'jds', 'bling', 'mail', 'quote-agent', 'texts', 'settings'];

// Which section a fresh mount should land on, read straight off the URL.
// This has to be the useState initializer, not an effect: the URL-sync
// effect below runs first on mount and — seeing the default 'dashboard' —
// would strip ?section= out of the address bar before any effect could
// read it. That's what sent every deep link (Design Studio's "back to
// Mockups", notification-email links) to the Dashboard instead.
function sectionFromUrl(): Section {
  const s = new URLSearchParams(window.location.search).get('section');
  return s && VALID_SECTIONS.includes(s as Section) ? (s as Section) : 'dashboard';
}

type QuoteFilter = 'all' | 'pending' | 'quoted' | 'accepted' | 'awaiting_approval' | 'approved' | 'in_production' | 'ready' | 'completed' | 'rejected' | 'archived';
type OrderFilter = 'all' | 'accepted' | 'completed';

// Customers table column sorting.
type CustomerSortKey = 'name' | 'email' | 'type' | 'spent' | 'designs' | 'quotes' | 'studio' | 'last_active' | 'joined';
// First click on a column sorts in its natural direction: text ascending,
// numbers and dates descending (biggest/newest first).
const CUSTOMER_SORT_DEFAULT_DIR: Record<CustomerSortKey, 'asc' | 'desc'> = {
  name: 'asc', email: 'asc', type: 'desc', spent: 'desc', designs: 'desc',
  quotes: 'desc', studio: 'desc', last_active: 'desc', joined: 'desc',
};
function customerSortValue(c: Customer, key: CustomerSortKey): string | number {
  switch (key) {
    case 'name': return (c.name || '').toLowerCase();
    case 'email': return (c.email || '').toLowerCase();
    case 'type': return c.buying ? 1 : 0;
    case 'spent': return c.paid_cents || 0;
    case 'designs': return c.design_count || 0;
    case 'quotes': return c.quote_count || 0;
    case 'studio': return c.activity?.design_studio_open || 0;
    case 'last_active': return c.last_active ? new Date(c.last_active).getTime() : 0;
    case 'joined': return c.created_at ? new Date(c.created_at).getTime() : 0;
  }
}
function CustomerSortTh({ label, k, sort, onSort, align, title }: {
  label: string;
  k: CustomerSortKey;
  sort: { key: CustomerSortKey; dir: 'asc' | 'desc' };
  onSort: (k: CustomerSortKey) => void;
  align?: 'right';
  title?: string;
}) {
  const active = sort.key === k;
  return (
    <th className={`px-3 py-2 font-medium whitespace-nowrap ${align === 'right' ? 'text-right' : ''}`} title={title}>
      <button
        type="button"
        onClick={() => onSort(k)}
        className={`inline-flex items-center gap-0.5 hover:text-gray-900 transition-colors ${active ? 'text-gray-900 font-semibold' : ''}`}
      >
        {label}
        <span className="text-[9px] leading-none w-2 text-left">{active ? (sort.dir === 'asc' ? '▲' : '▼') : ''}</span>
      </button>
    </th>
  );
}

// Sidebar nav, grouped. Categories, Orders, and Promotions are deliberately
// NOT in the sidebar — they're routable via ?section= deep-links and reachable
// as sub-tabs inside Products / Pipeline / Settings respectively. Keeps the
// sidebar manageable (was 16 flat items; now 11 in 4 groups).
// Items can either flip activeSection (internal admin section) or navigate
// to a route via `to` (e.g. the customer-facing Design Studio at /design).
// `external: true` means `to` is a full URL on another host (StoneCut lives at
// rhinestones.tshirtbrothers.com), so it renders as an <a> in a new tab.
type NavItem =
  | { key: Section; label: string; icon: typeof LayoutDashboard; to?: never; external?: never }
  | { key: string; label: string; icon: typeof LayoutDashboard; to: string; external?: boolean };
const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  // Dashboard + Pipeline merged into one landing: the Pipeline page now
  // shows the four stat cards above the search/filter list.
  { label: 'Workflow', items: [
    { key: 'dashboard', label: 'Dashboard',    icon: LayoutDashboard },
    { key: 'quotes',    label: 'Quotes',       icon: ClipboardList },
    { key: 'invoices',  label: 'Invoices',     icon: Receipt },
    { key: 'mail',      label: 'Mail',         icon: Mail },
    { key: 'quote-agent', label: 'Quote Agent', icon: Bot },
    { key: 'texts',     label: 'Texts',        icon: MessageSquare },
    { key: 'customers', label: 'Customers',    icon: Users },
    { key: 'group-stores', label: 'Web Stores', icon: Store, to: '/admin/group-stores' },
    // Every store order, whatever its status. The dashboard and Post Office
    // only show open ones, so shipped/delivered orders need a home.
    { key: 'store-orders', label: 'Store Orders', icon: ShoppingBag, to: '/admin/store-orders' },
  ]},
  { label: 'Catalog', items: [
    { key: 'products',    label: 'Products',     icon: Package },
    { key: 'shelf-stock', label: 'Shelf Stock',  icon: Boxes },
    { key: 'art-library', label: 'Art Library',  icon: FolderOpen },
  ]},
  { label: 'Production', items: [
    { key: 'studio',    label: 'Design Studio',    icon: Palette, to: '/design' },
    { key: 'designs',   label: 'Customer Designs', icon: Palette },
    { key: 'workspace', label: 'Art Editor',       icon: FolderOpen },
    { key: 'mockups',   label: 'Mockups',          icon: Eye },
    { key: 'gangsheet', label: 'Gang Sheets',      icon: Layers },
    // One entry for the vendor file sender — the dedicated page also links
    // to the DTF order queue, so the queue doesn't need its own nav row.
    { key: 'vendor-send', label: 'File Sender', icon: Send, to: '/admin/vendor-send' },
    { key: 'post-office', label: 'Post Office', icon: Truck, to: '/admin/post-office' },
    { key: 'embroidery',label: 'Embroidery',       icon: Sparkles },
    { key: 'stitch-estimator', label: 'Stitch Estimator', icon: Calculator, to: '/stitch-estimator' },
    { key: 'fonts',     label: 'Custom Fonts',     icon: Type },
    { key: 'stonecut',  label: 'StoneCut',         icon: Gem, to: 'https://rhinestones.tshirtbrothers.com', external: true },
    // The rate card behind /bling plus gallery curation for designs published
    // out of StoneCut. Sits next to StoneCut because that's where the designs
    // it curates come from.
    { key: 'bling',     label: 'Bling Pricing',    icon: Gem },
    { key: 'purchasing', label: 'Blanks (S&S)',    icon: Package },
    { key: 'jds',        label: 'Blanks (JDS)',    icon: Package },
  ]},
  { label: 'Marketing', items: [
    { key: 'prospects', label: 'Sales Prospects', icon: Target },
    { key: 'blog',      label: 'Blog',         icon: PenSquare },
    { key: 'campaigns', label: 'Email Blasts', icon: Send },
    { key: 'newsletters', label: 'Newsletters', icon: Mail },
    // Seasonal: the customer Christmas gift mail-out (addresses from
    // /christmas-gift). Retire after the gifts go out.
    { key: 'christmas-gifts', label: 'Christmas Gifts', icon: Gift },
    { key: 'hero-slides', label: 'Hero Slides', icon: GalleryHorizontal },
    { key: 'pricing',   label: 'AI Pricing',   icon: DollarSign },
    { key: 'instant-quote-pricing', label: 'Instant Quote Pricing', icon: Calculator },
  ]},
  { label: '', items: [
    { key: 'settings',  label: 'Settings',     icon: Settings },
  ]},
];

// Backdrop for every artwork thumbnail on a quote. Print files are exported
// on a transparent background, so white or pale art rendered on a white card
// looks like an empty box — the shop reads it as "the customer attached
// nothing" (quote #300). A checkerboard makes transparency visible and keeps
// light ink readable.
const ART_TILE = 'border border-gray-200 [background-image:repeating-conic-gradient(#d4d4d8_0%_25%,#ffffff_0%_50%)] [background-size:14px_14px]';

const STATUS_COLORS: Record<string, string> = {
  pending: 'bg-yellow-100 text-yellow-800',
  reviewed: 'bg-orange-100 text-orange-800',
  quoted: 'bg-purple-100 text-purple-800',
  approved: 'bg-green-100 text-green-800',
  accepted: 'bg-emerald-100 text-emerald-800',
  completed: 'bg-blue-100 text-blue-800',
  rejected: 'bg-red-100 text-red-800',
  draft: 'bg-gray-100 text-gray-800',
  sent: 'bg-blue-100 text-blue-800',
  paid: 'bg-green-100 text-green-800',
  partial: 'bg-lime-100 text-lime-800',
  overdue: 'bg-red-100 text-red-800',
  // The order ladder between deposit and done. in_production and ready are
  // shared with the gang sheet queue — same word, same meaning, same colour.
  awaiting_approval: 'bg-indigo-100 text-indigo-800',
  in_production: 'bg-amber-100 text-amber-800',
  ready: 'bg-teal-100 text-teal-800',
  // Gang-sheet-only states, so a DTF row does not fall through to the grey
  // default and read as inert.
  pending_payment: 'bg-gray-100 text-gray-500',
  canceled: 'bg-gray-100 text-gray-500',
  cancelled: 'bg-gray-100 text-gray-500',
  published: 'bg-green-100 text-green-800',
  // Storefront orders end at 'fulfilled' — shipped or handed over.
  fulfilled: 'bg-blue-100 text-blue-800',
};

// Every state a quote can hold once the deposit is in — post-deposit admin
// actions (balance request, updated-quote email, mark complete) apply to
// all of them, not just 'accepted'. 'paid' belongs here too: the Stripe
// webhook and the invoice "Mark paid" path both write it, so leaving it out
// hid every post-deposit action on fully-paid orders.
const POST_DEPOSIT_STATUSES = ['accepted', 'paid', 'awaiting_approval', 'approved', 'in_production', 'ready'];

// The production ladder, in the order a job actually travels. Every list that
// moves a job between stages offers this same set — the quotes row menu, the
// pipeline rows and the order detail panel — so "set In Production" is in the
// same place on every quote and every invoice regardless of how the job got
// its money (deposit link, full invoice, cash at the counter).
//
// It used to be split: unpaid jobs were offered only Pending/Quoted, and
// 'Start Production' appeared solely on status 'approved'. In practice almost
// nothing is ever 'approved' — jobs sit at 'quoted', 'accepted' or 'paid' —
// so on most orders the stage simply could not be set at all.
// 'Completed' is deliberately not on the ladder: the buttons at the bottom of
// the detail panel complete a job properly (stamp + notify + review request),
// where a ladder entry would only flip the status field.
const STAGE_LADDER = [
  ['pending', 'Pending'],
  ['quoted', 'Quoted'],
  ['accepted', 'Deposit Paid'],
  ['awaiting_approval', 'Awaiting Approval'],
  ['approved', 'Approved'],
  ['in_production', 'In Production'],
  ['ready', 'Ready'],
] as const;

// A job can be pushed onto the press from any live stage. Only the states
// that are already at or past production — or dead — have nothing to start.
const PRODUCTION_STARTABLE = (status?: string | null) =>
  !['in_production', 'ready', 'completed', 'rejected'].includes(String(status || ''));

// The in-production checklist, in the order the shop works it. Ordered and
// received are separate ticks because the press schedules off goods in hand,
// not off a PO number. Keys must match PRODUCTION_STEPS in routes/quotes.js.
// One row shape for the quotes Actions menu, so every item lines up on the
// same icon gutter and shares one hover state. Accent colours are added per
// item; the default is inherited gray.
const ROW_ACTION = 'w-full text-left px-3 py-2 text-sm flex items-center gap-2.5 hover:bg-gray-50 transition-colors';
const ROW_SUB = 'w-full text-left px-3 py-1.5 text-sm flex items-center gap-2.5 hover:bg-gray-50 transition-colors';
const MENU_HEADING = 'px-3 pt-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400';
const MENU_GROUP = 'border-t border-gray-100 mt-1 pt-0.5';

const PRODUCTION_CHECKLIST = [
  ['blanks_ordered', 'Blanks ordered'],
  ['blanks_received', 'Blanks received'],
  ['print_ordered', 'Gang sheets ordered'],
  ['prints_received', 'Gang sheets received'],
  ['press_in_progress', 'Press in progress'],
  ['pressed', 'Pressed'],
] as const;

// Fairburn, GA combined sales tax — matches the quote engine's TAX_RATE.
// Used as the invoice editor's starting rate for hand-built invoices only;
// anything derived from a quote opens at 0 because quote estimated_price is
// already tax-inclusive.
const DEFAULT_INVOICE_TAX_RATE = '7.75';

type InvoiceFilter = 'all' | 'draft' | 'sent' | 'partial' | 'paid' | 'overdue' | 'archived';
type InvoiceView = 'list' | 'create' | 'preview';

// Customer private asset library panel — admin uploads graphics that only this
// customer (plus admins) can see.
function CustomerAssetsPanel({ customerId }: { customerId: string }) {
  type Asset = { id: number; name: string; image_url: string; file_type: string | null; created_at: string };
  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; failed: number }>({ done: 0, total: 0, failed: 0 });
  const [assetFiles, setAssetFiles] = useState<File[]>([]);
  const token = localStorage.getItem('tsb_token') || '';

  async function load() {
    setLoading(true);
    try {
      const r = await fetch(`/api/admin/customers/${customerId}/assets`, { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) setAssets(await r.json());
    } finally { setLoading(false); }
  }

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [customerId]);

  async function uploadAll() {
    if (assetFiles.length === 0) return;
    setUploading(true);
    setProgress({ done: 0, total: assetFiles.length, failed: 0 });
    let done = 0;
    let failed = 0;
    for (const file of assetFiles) {
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const name = file.name.replace(/\.[^.]+$/, '') || file.name;
        const r = await fetch(`/api/admin/customers/${customerId}/assets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ name, imageBase64: dataUrl, filename: file.name, file_type: file.type }),
        });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Upload failed (${r.status})`);
        done++;
      } catch (e: unknown) {
        failed++;
        console.error('[customer assets] upload failed:', file.name, e);
      }
      setProgress({ done: done + failed, total: assetFiles.length, failed });
    }
    setAssetFiles([]);
    await load();
    setUploading(false);
    if (failed > 0) alert(`${failed} of ${assetFiles.length} files failed to upload. Check the browser console for details.`);
  }

  async function remove(id: number) {
    if (!confirm('Delete this asset?')) return;
    const r = await fetch(`/api/admin/customer-assets/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    if (r.ok) await load();
  }

  async function moveToLibrary(id: number) {
    if (!confirm('Move this asset to the shared Admin Library? It will no longer be private to this customer.')) return;
    const r = await fetch(`/api/admin/customer-assets/${id}/move-to-library`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ category: 'general' }),
    });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      alert(d.error || 'Move failed');
      return;
    }
    await load();
  }

  return (
    <div>
      <h4 className="font-medium text-gray-900 mb-3">
        Private Assets ({assets.length})
        <span className="text-xs font-normal text-gray-500 ml-2">Only this customer + admins can see these.</span>
      </h4>

      <div
        className="bg-gray-50 border-2 border-dashed border-gray-300 rounded-lg p-4 mb-3 text-center hover:border-red-400 hover:bg-red-50/30 transition-colors"
        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
        onDrop={(e) => {
          e.preventDefault();
          const dropped = Array.from(e.dataTransfer.files || []).filter((f) => /image\/|\.svg$|\.pdf$/.test(f.type + f.name));
          if (dropped.length > 0) setAssetFiles((prev) => [...prev, ...dropped]);
        }}
      >
        <label className="cursor-pointer">
          <Upload className="w-5 h-5 text-gray-400 mx-auto mb-1" />
          <p className="text-xs text-gray-600 font-medium">Drop files here or click to pick</p>
          <p className="text-[10px] text-gray-400">Hold Cmd/Ctrl or Shift in the picker to select many at once</p>
          <input
            type="file"
            accept="image/*,.svg,.pdf"
            multiple
            onChange={(e) => setAssetFiles(Array.from(e.target.files || []))}
            className="hidden"
          />
        </label>
        {assetFiles.length > 0 && (
          <div className="mt-2 pt-2 border-t border-gray-200">
            <p className="text-[10px] text-gray-600 mb-1.5">
              {assetFiles.length} file{assetFiles.length === 1 ? '' : 's'} ready:{' '}
              <span className="text-gray-400">{assetFiles.slice(0, 3).map((f) => f.name).join(', ')}{assetFiles.length > 3 ? `, +${assetFiles.length - 3} more` : ''}</span>
            </p>
            <div className="flex gap-2 justify-center">
              <button
                type="button"
                onClick={(e) => { e.preventDefault(); setAssetFiles([]); }}
                className="text-[11px] text-gray-500 hover:text-gray-700 px-2 py-1"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={(e) => { e.preventDefault(); uploadAll(); }}
                disabled={uploading}
                className="px-3 py-1.5 text-xs bg-red-600 hover:bg-red-700 text-white rounded disabled:opacity-50 flex items-center gap-1"
              >
                {uploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                {uploading ? `Uploading ${progress.done}/${progress.total}…` : `Upload ${assetFiles.length} file${assetFiles.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-gray-400" /></div>
      ) : assets.length === 0 ? (
        <p className="text-xs text-gray-400 text-center py-4">No private assets yet.</p>
      ) : (
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2">
          {assets.map((a) => {
            const isPdf = (a.file_type || '').toLowerCase().includes('pdf') || /\.pdf(\?|$)/i.test(a.image_url);
            return (
            <div key={a.id} className="relative group bg-white border border-gray-200 rounded-lg overflow-hidden">
              <a href={a.image_url} target="_blank" rel="noopener noreferrer" className="block aspect-square bg-gray-50">
                {isPdf ? (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-red-600">
                    <FileText className="w-8 h-8" />
                    <span className="text-[10px] font-semibold tracking-wide">PDF</span>
                  </div>
                ) : (
                  <img src={a.image_url} alt={a.name} className="w-full h-full object-contain" />
                )}
              </a>
              <p className="text-[10px] text-gray-700 px-1.5 py-1 truncate">{a.name}</p>
              <div className="absolute top-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 transition">
                <button
                  onClick={() => moveToLibrary(a.id)}
                  className="bg-white/90 hover:bg-blue-50 text-blue-700 p-1 rounded shadow"
                  title="Move to shared Admin Library"
                >
                  <FolderOpen className="w-3 h-3" />
                </button>
                <button
                  onClick={() => remove(a.id)}
                  className="bg-white/90 hover:bg-red-50 text-red-600 p-1 rounded shadow"
                  title="Delete"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// S&S Pricing helper for the Send Price modal
function SSPricingInfo({ productName, quantity, printAreas }: { productName: string; quantity: number; printAreas?: unknown }) {
  const { data, isLoading } = useQuery({
    queryKey: ['ss-pricing', productName],
    queryFn: async () => {
      // Search for product to get its ss_id, then fetch pricing
      const searchRes = await fetch(`/api/products?search=${encodeURIComponent(productName)}&limit=1`);
      if (!searchRes.ok) return null;
      const searchData = await searchRes.json();
      const product = searchData.products?.[0];
      if (!product?.ss_id) return null;

      const priceRes = await fetch(`/api/products/pricing/${product.ss_id}`);
      if (!priceRes.ok) return null;
      const priceData = await priceRes.json();
      return priceData.pricing;
    },
    enabled: !!productName,
    staleTime: 1000 * 60 * 30,
  });

  if (isLoading) return <div className="bg-blue-50 rounded-lg p-4 mb-4 text-sm text-blue-600">Loading S&S pricing...</div>;
  if (!data) return null;

  const areas = Array.isArray(printAreas) ? printAreas : [];
  const wholesaleCost = data.customerPrice * quantity;
  const retailValue = data.retailPrice * quantity;

  return (
    <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6">
      <h4 className="text-sm font-bold text-blue-900 mb-3">S&S Activewear Wholesale Cost</h4>
      <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
        <div className="text-blue-700">Your cost per item:</div>
        <div className="font-semibold text-blue-900">${data.customerPrice.toFixed(2)}</div>
        <div className="text-blue-700">Retail price per item:</div>
        <div className="font-semibold text-blue-900">${data.retailPrice.toFixed(2)}</div>
        <div className="text-blue-700">Qty:</div>
        <div className="font-semibold text-blue-900">{quantity}</div>
        <div className="text-blue-700">Total wholesale cost:</div>
        <div className="font-bold text-blue-900">${wholesaleCost.toFixed(2)}</div>
        <div className="text-blue-700">Total retail value:</div>
        <div className="font-semibold text-gray-500">${retailValue.toFixed(2)}</div>
        {areas.length > 0 && (
          <>
            <div className="text-blue-700">Print areas:</div>
            <div className="font-semibold text-blue-900">{areas.join(', ')}</div>
          </>
        )}
      </div>
      <div className="mt-3 pt-3 border-t border-blue-200">
        <p className="text-xs text-blue-600">
          Suggested markup: Set your base price above ${data.customerPrice.toFixed(2)}/item.
          At 2x markup → ${(data.customerPrice * 2).toFixed(2)}/item (${(data.customerPrice * 2 * quantity).toFixed(2)} total).
          Add printing costs on top.
        </p>
      </div>
    </div>
  );
}

// ─── Gang Sheet List ─────────────────────────────────────────────────────────

function GangSheetList() {
  // total_cost is a Postgres NUMERIC, which node-postgres returns as a string.
  // Type it as `number | string` so we don't accidentally call number methods on it.
  const [sheets, setSheets] = useState<{ id: number; name: string; sheet_length_ft: number; pricing_tier: string; total_cost: number | string; status: string; design_count: number; preview_url?: string | null; created_at: string; updated_at: string }[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('tsb_token');
    fetch('/api/admin/gangsheets', { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : [])
      .then(setSheets)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const handleDelete = async (id: number) => {
    if (!confirm('Delete this gang sheet?')) return;
    const token = localStorage.getItem('tsb_token');
    await fetch(`/api/admin/gangsheets/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    setSheets(prev => prev.filter(s => s.id !== id));
  };

  const authHdrs = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token')}` });

  const handleCopy = async (id: number) => {
    const res = await fetch(`/api/admin/gangsheets/${id}/duplicate`, { method: 'POST', headers: authHdrs() });
    const data = await res.json().catch(() => ({}));
    if (res.ok) setSheets(prev => [{ ...data, design_count: prev.find(s => s.id === id)?.design_count || 0 }, ...prev]);
  };

  // Email/Text a sheet's print file straight from the folder. Works once the
  // sheet has a composed file on Spaces (any past checkout/vendor/File-menu
  // send); otherwise the server explains to send from the builder once.
  const [shareTarget, setShareTarget] = useState<{ id: number; name: string; kind: 'email' | 'sms' } | null>(null);
  const [shareTo, setShareTo] = useState('');
  const [shareBusy, setShareBusy] = useState(false);
  const [shareMsg, setShareMsg] = useState<string | null>(null);

  const handleShareSend = async () => {
    if (!shareTarget || !shareTo.trim() || shareBusy) return;
    setShareBusy(true);
    setShareMsg(null);
    try {
      const res = await fetch(`/api/admin/gangsheets/${shareTarget.id}/send`, {
        method: 'POST',
        headers: authHdrs(),
        body: JSON.stringify({ [shareTarget.kind === 'email' ? 'email' : 'phone']: shareTo.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Send failed — try again');
      setShareMsg('ok');
      setTimeout(() => { setShareTarget(null); setShareMsg(null); setShareTo(''); }, 1500);
    } catch (err: any) {
      setShareMsg(err?.message || 'Send failed — try again');
    } finally {
      setShareBusy(false);
    }
  };

  if (loading) return <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-orange-500" /></div>;

  if (sheets.length === 0) {
    return (
      <div className="text-center py-16 bg-white rounded-xl border border-gray-200">
        <Layers className="w-12 h-12 text-gray-300 mx-auto mb-3" />
        <p className="text-gray-500 font-medium">No gang sheets yet</p>
        <p className="text-sm text-gray-400 mt-1">Create your first gang sheet to start laying out DTF transfers</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {sheets.map(s => {
        const count = s.design_count || 0;
        // Phones: the sheet's info on one line and the actions on a second,
        // full-width row with thumb-sized buttons. From sm up it's one row.
        const actionCls = 'flex-1 sm:flex-none flex items-center justify-center p-2.5 sm:p-2 text-gray-400 rounded-lg';
        return (
        <div key={s.id} className="bg-white rounded-xl border border-gray-200 p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 hover:border-orange-300 transition">
          <Link to={`/admin/gangsheet/${s.id}`} className="flex items-center gap-3 sm:gap-4 flex-1 min-w-0">
            {s.preview_url ? (
              <img src={s.preview_url} alt="" className="w-14 h-14 object-cover object-top rounded-lg border border-gray-200 bg-white flex-shrink-0" />
            ) : (
              <div className="w-14 h-14 bg-orange-100 rounded-lg flex items-center justify-center flex-shrink-0">
                <Layers className="w-5 h-5 text-orange-600" />
              </div>
            )}
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-gray-900 truncate">{s.name || `Gang sheet #${s.id}`}</p>
              <p className="text-xs text-gray-500 truncate">
                {count} design{count === 1 ? '' : 's'} · {Number(s.sheet_length_ft || 1).toFixed(1).replace(/\.0$/, '')} ft · {s.pricing_tier || 'standard'}
              </p>
            </div>
            <div className="text-right flex-shrink-0">
              <p className="font-bold text-green-700 whitespace-nowrap">${Number(s.total_cost || 0).toFixed(2)}</p>
              <span className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded-full ${s.status === 'exported' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                {s.status || 'draft'}
              </span>
            </div>
          </Link>
          <div className="flex gap-1 flex-shrink-0 border-t border-gray-100 pt-2 sm:border-0 sm:pt-0">
            <Link to={`/admin/gangsheet/${s.id}`} title="Open" aria-label="Open" className={`${actionCls} hover:text-orange-500 hover:bg-orange-50`}>
              <Edit3 className="w-4 h-4" />
            </Link>
            <button onClick={() => handleCopy(s.id)} title="Make a copy" aria-label="Make a copy" className={`${actionCls} hover:text-blue-500 hover:bg-blue-50`}>
              <Copy className="w-4 h-4" />
            </button>
            <button onClick={() => { setShareTarget({ id: s.id, name: s.name, kind: 'email' }); setShareTo(''); setShareMsg(null); }} title="Email print file" aria-label="Email print file" className={`${actionCls} hover:text-green-600 hover:bg-green-50`}>
              <Mail className="w-4 h-4" />
            </button>
            <button onClick={() => { setShareTarget({ id: s.id, name: s.name, kind: 'sms' }); setShareTo(''); setShareMsg(null); }} title="Text print file" aria-label="Text print file" className={`${actionCls} hover:text-purple-600 hover:bg-purple-50`}>
              <MessageSquare className="w-4 h-4" />
            </button>
            <button onClick={() => handleDelete(s.id)} title="Delete" aria-label="Delete" className={`${actionCls} hover:text-red-500 hover:bg-red-50`}>
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>
        );
      })}

      {shareTarget && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => { if (!shareBusy) { setShareTarget(null); setShareMsg(null); } }}>
          <div className="bg-white rounded-xl shadow-2xl p-5 w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-sm font-bold text-gray-900 mb-1">
              {shareTarget.kind === 'email' ? 'Email' : 'Text'} “{shareTarget.name}”
            </h3>
            <p className="text-xs text-gray-500 mb-3">Sends a download link to the 300 DPI print PNG. The link works for 7 days.</p>
            <input
              autoFocus
              type={shareTarget.kind === 'email' ? 'email' : 'tel'}
              placeholder={shareTarget.kind === 'email' ? 'name@example.com' : '(555) 123-4567'}
              value={shareTo}
              onChange={(e) => setShareTo(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleShareSend(); }}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mb-3 focus:outline-none focus:border-orange-500"
              style={{ fontSize: '16px' }}
            />
            {shareMsg && (
              <p className={`text-xs mb-3 ${shareMsg === 'ok' ? 'text-green-700' : 'text-red-600'}`}>
                {shareMsg === 'ok' ? 'Sent ✓' : shareMsg}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button onClick={() => { setShareTarget(null); setShareMsg(null); }} disabled={shareBusy} className="px-3 py-1.5 text-xs font-medium text-gray-600 rounded-lg hover:bg-gray-100 disabled:opacity-50">
                Cancel
              </button>
              <button onClick={() => void handleShareSend()} disabled={shareBusy || !shareTo.trim()} className="px-4 py-1.5 text-xs font-semibold text-white bg-orange-500 rounded-lg hover:bg-orange-600 disabled:opacity-50">
                {shareBusy ? 'Sending…' : 'Send'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Lightweight toast + confirm helpers. Defined inline in this file because
// every admin action that needs them lives here, and keeping them local
// avoids spinning up a new shared module just for an admin-page concern.
type Toast = { id: number; message: string; tone: 'success' | 'error' };
type ConfirmRequest = { message: string; danger?: boolean; resolve: (ok: boolean) => void };

export default function AdminPage() {
  const navigate = useNavigate();
  const [, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  // Dashboard + Pipeline merged: 'quotes' (= Pipeline) is now the landing.
  const [activeSection, setActiveSection] = useState<Section>(sectionFromUrl);
  // Quote id handed to the Blanks (S&S) purchasing builder by the quote
  // menu's "Order blanks" action; cleared once the builder consumes it.
  const [purchasingQuoteId, setPurchasingQuoteId] = useState<number | null>(null);
  const [purchasingInvoiceId, setPurchasingInvoiceId] = useState<string | null>(null);
  // Ready order the Buy Label & Ship modal is open for.
  const [shipLabelQuote, setShipLabelQuote] = useState<any | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Which desktop top-nav group dropdown is open (label string), if any.
  const [openNavGroup, setOpenNavGroup] = useState<string | null>(null);

  // Convert an accepted/completed quote into a draft invoice. Pre-fills the
  // invoice form from the quote and jumps to the invoice editor so the admin
  // doesn't have to retype customer/product info. (`toast` and the form state
  // are referenced below — function declaration is hoisted so callers above it
  // still see it.)
  // (Defined later via const, so do not move this above the toast helper.)

  // Toasts: short status messages that fade out after 3.5s.
  // Which quote's attached files are open in the viewer.
  const [filesQuote, setFilesQuote] = useState<Quote | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastIdRef = useRef(0);
  const toast = (message: string, tone: Toast['tone'] = 'success') => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, message, tone }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3500);
  };

  // confirmDestructive: promise-based confirm dialog. Returns true if the
  // admin clicks the danger-styled confirm, false on cancel/dismiss. Replaces
  // window.confirm() so destructive actions get a consistent UI.
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const confirmDestructive = (message: string): Promise<boolean> =>
    new Promise((resolve) => setConfirmRequest({ message, danger: true, resolve }));

  // Reassign owner modal — used to correct ownership when a design was saved
  // on a shared/wrong login. Works for both saved_designs (Customer Designs
  // tiles) and the same rows surfaced via studio-mockups (Mockups page).
  const [reassignDesign, setReassignDesign] = useState<{ id: number; currentOwner: string } | null>(null);
  const [reassignEmail, setReassignEmail] = useState('');
  const [reassignBusy, setReassignBusy] = useState(false);
  async function submitReassign() {
    if (!reassignDesign || !reassignEmail.trim()) return;
    setReassignBusy(true);
    try {
      const res = await fetch(`/api/admin/customer-designs/${reassignDesign.id}/owner`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
        body: JSON.stringify({ email: reassignEmail.trim() }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        toast(j.error || 'Reassign failed', 'error');
        return;
      }
      const data = await res.json();
      toast(`Reassigned to ${data.new_owner?.name || data.new_owner?.email}`);
      queryClient.invalidateQueries({ queryKey: ['admin', 'customer-designs'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'studio-mockups'] });
      setReassignDesign(null);
      setReassignEmail('');
    } catch {
      toast('Network error', 'error');
    } finally {
      setReassignBusy(false);
    }
  }

  // "Fix in Art Library" hand-off: when the admin clicks Fix on a Customer
  // Designs tile, we stash the source image + target here, switch to the
  // workspace section, and DesignWorkspace consumes these via props.
  const [artLibraryImage, setArtLibraryImage] = useState<string | null>(null);
  const [artLibraryTarget, setArtLibraryTarget] = useState<{ type: 'quote' | 'design'; id: number; label: string } | null>(null);

  // Add-product modal state.
  const [showAddProduct, setShowAddProduct] = useState(false);
  const [addProductForm, setAddProductForm] = useState({
    name: '', category: 'Custom', price: '', description: '', image_url: '',
  });
  const [addProductSaving, setAddProductSaving] = useState(false);
  const [addProductUploading, setAddProductUploading] = useState(false);
  const addProductFileInputRef = useRef<HTMLInputElement | null>(null);
  async function handleAddProductImageFile(file: File) {
    if (!file.type.startsWith('image/')) {
      toast('Please choose an image file', 'error');
      return;
    }
    setAddProductUploading(true);
    try {
      const token = localStorage.getItem('tsb_token') || '';
      const signRes = await fetch('/api/admin/upload-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ filename: file.name, contentType: file.type }),
      });
      if (!signRes.ok) {
        const j = await signRes.json().catch(() => ({}));
        toast(j.error || 'Could not start upload', 'error');
        return;
      }
      const { uploadUrl, fileUrl } = await signRes.json();
      const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': file.type, 'x-amz-acl': 'public-read' },
        body: file,
      });
      if (!putRes.ok) {
        toast('Upload failed', 'error');
        return;
      }
      setAddProductForm((p) => ({ ...p, image_url: fileUrl }));
    } catch {
      toast('Upload error', 'error');
    } finally {
      setAddProductUploading(false);
    }
  }
  async function submitAddProduct(e: FormEvent) {
    e.preventDefault();
    if (!addProductForm.name.trim()) { toast('Name is required', 'error'); return; }
    setAddProductSaving(true);
    try {
      const res = await fetch('/api/admin/custom-products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
        body: JSON.stringify({
          name: addProductForm.name.trim(),
          category: addProductForm.category.trim() || 'Custom',
          price: addProductForm.price ? parseFloat(addProductForm.price) : null,
          description: addProductForm.description.trim() || null,
          image_url: addProductForm.image_url.trim() || null,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        toast(j.error || 'Failed to add product', 'error');
        return;
      }
      toast('Product added');
      queryClient.invalidateQueries({ queryKey: ['admin', 'products'] });
      setShowAddProduct(false);
      setAddProductForm({ name: '', category: 'Custom', price: '', description: '', image_url: '' });
    } catch {
      toast('Network error', 'error');
    } finally {
      setAddProductSaving(false);
    }
  }

  // Keep the address bar honest about which section you're looking at.
  //
  // ?section= was read on mount but never written, so a single arrival from
  // a notification email ("/admin?section=quotes&id=123") pinned that param
  // in the URL forever: clicking Dashboard changed the screen but not the
  // address, and the next refresh re-read the stale param and dropped you
  // back on Quotes (Kevin, 2026-10-02). Writing it on every change also
  // makes every admin screen bookmarkable and refresh-stable.
  //
  // replace: true — moving between sections is not browser history, and
  // the Dashboard is the default so it carries no param at all.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const current = params.get('section');
    if (activeSection === 'dashboard') {
      if (!current) return;
      params.delete('section');
    } else {
      if (current === activeSection) return;
      params.set('section', activeSection);
    }
    // A deep link's one-shot row highlight shouldn't survive a section change.
    params.delete('id');
    setSearchParams(params, { replace: true });
  }, [activeSection, setSearchParams]);

  // Deep-link from notification emails: /admin?section=quotes&id=123 lands on
  // the Quotes section so the admin doesn't have to navigate from Dashboard.
  // The matching row is scrolled into view + briefly highlighted via the
  // `id="quote-<n>"` attribute on each row.
  const [highlightedQuoteId, setHighlightedQuoteId] = useState<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const section = params.get('section');
    const id = params.get('id');
    const editInvoice = params.get('editInvoice');
    // activeSection itself is seeded from the URL by sectionFromUrl() in the
    // useState initializer — see the comment there. This effect only handles
    // the extra params that ride along with a deep link.
    if (id && /^\d+$/.test(id)) {
      setHighlightedQuoteId(id);
    }
    // ?section=purchasing&quote=<id> — the mockup-approved email's "Order
    // the Blanks" button lands here with the PO builder prefilled from the
    // quote's line items.
    const prefillQuote = params.get('quote');
    if (section === 'purchasing' && prefillQuote && /^\d+$/.test(prefillQuote)) {
      setPurchasingQuoteId(Number(prefillQuote));
    }
    // ?section=purchasing&invoice=<id> — same, prefilled from an invoice's
    // line items (used by row menus in components that can't reach state).
    const prefillInvoice = params.get('invoice');
    if (section === 'purchasing' && prefillInvoice && /^\d+$/.test(prefillInvoice)) {
      setPurchasingInvoiceId(prefillInvoice);
    }
    // Round-trip return from Design Studio: ?section=quotes&openQuote=<id>
    // means we just attached a mockup to a quote; reopen the quote detail
    // modal with the fresh mockup showing.
    const openQuote = params.get('openQuote');
    if (openQuote && /^\d+$/.test(openQuote)) {
      (async () => {
        try {
          const q = await fetchQuote(openQuote);
          setDetailQuote(q);
          const next = new URLSearchParams(window.location.search);
          next.delete('openQuote');
          setSearchParams(next, { replace: true });
        } catch (e) {
          console.warn('[admin] openQuote load failed:', e);
        }
      })();
    }
    // Round-trip return from Design Studio: ?section=invoices&editInvoice=<id>
    // means we just attached a mockup; reopen the invoice editor with the
    // mockup populated (the API GET joins mockup_preview_url(_back)).
    if (editInvoice && /^\d+$/.test(editInvoice)) {
      (async () => {
        try {
          const inv = await fetchInvoice(editInvoice);
          setEditingInvoiceId(inv.id);
          setEditingInvoiceFull(inv);
          setInvoiceQuoteId(inv.quote_id != null ? Number(inv.quote_id) : null);
          setInvoiceForm({
            customer_name: inv.customer_name || '',
            customer_email: inv.customer_email || '',
            customer_phone: inv.customer_phone || '',
            cc_emails: (inv.cc_emails || []).join(', '),
            customer_address: '',
            items: Array.isArray(inv.items) ? inv.items : [{ description: '', quantity: 1, unit_price: 0 }],
            tax: String(inv.tax || 0),
            shipping: String(inv.shipping || 0),
            discount: String(inv.discount || 0),
            notes: inv.notes || '',
            due_date: dateInputValue(inv.due_date),
            mockup_id: inv.mockup_id ?? null,
            mockup_preview_url: inv.mockup_preview_url ?? null,
            mockup_preview_url_back: inv.mockup_preview_url_back ?? null, extra_mockups: (inv.extra_mockups ?? []),
          });
          setInvoiceView('create');
          // Strip the editInvoice param so a refresh doesn't redo the load
          // (and so a follow-up navigation has a clean URL).
          const next = new URLSearchParams(window.location.search);
          next.delete('editInvoice');
          setSearchParams(next, { replace: true });
        } catch (e) {
          console.warn('[admin] editInvoice load failed:', e);
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [quoteFilter, setQuoteFilter] = useState<QuoteFilter>('all');
  const [quoteSearch, setQuoteSearch] = useState('');
  const [quoteSort, setQuoteSort] = useState<'newest' | 'date_needed'>('newest');
  const [orderSearch, setOrderSearch] = useState('');
  const [orderSort, setOrderSort] = useState<'newest' | 'date_needed'>('newest');
  const [productSearch, setProductSearch] = useState('');
  const [productPage, setProductPage] = useState(1);
  const [openActionMenu, setOpenActionMenu] = useState<string | null>(null);
  // The quotes/orders tables sit in overflow-x-auto wrappers, which clip
  // absolutely-positioned children — the row Actions menus render
  // position:fixed at the button's screen corner instead, and close on
  // any scroll so they never drift from their button.
  const [actionMenuPos, setActionMenuPos] = useState<React.CSSProperties | null>(null);
  const toggleRowActionMenu = (id: string, e: React.MouseEvent<HTMLButtonElement>) => {
    if (openActionMenu === id) { setOpenActionMenu(null); return; }
    const r = e.currentTarget.getBoundingClientRect();
    const right = window.innerWidth - r.right;
    const gutter = 8;
    const below = window.innerHeight - r.bottom - 4 - gutter;
    const above = r.top - 4 - gutter;
    // Rows near the bottom of the window have no room below the button, so cap
    // maxHeight to the space that actually exists (the menu's own overflow-y
    // scrolls the rest) and flip above the button when there's more room there.
    setActionMenuPos(
      below >= 240 || below >= above
        ? { top: r.bottom + 4, right, maxHeight: Math.max(160, below) }
        : { bottom: window.innerHeight - r.top + 4, right, maxHeight: Math.max(160, above) }
    );
    actionMenuOpenedAt.current = Date.now();
    setOpenActionMenu(id);
  };
  const actionMenuOpenedAt = useRef(0);
  useEffect(() => {
    if (!openActionMenu) return;
    // Scrolling the menu's own overflow must not count as the page moving
    // out from under it. Nor does the scroll the opening click itself
    // causes: focusing the button nudges the table's overflow-x wrapper,
    // which fired this listener and closed the menu before it was seen —
    // every row menu took two clicks.
    const close = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('[data-row-action-menu]')) return;
      if (Date.now() - actionMenuOpenedAt.current < 350) return;
      setOpenActionMenu(null);
    };
    window.addEventListener('scroll', close, true);
    return () => window.removeEventListener('scroll', close, true);
  }, [openActionMenu]);

  // Pricing Assistant state
  const [pricingForm, setPricingForm] = useState({
    brand: 'gildan',
    product_type: 't-shirt',
    quantity: 24,
    print_method: 'screen-print',
    print_areas: 1,
    colors_in_design: 1,
    design_size: 'standard',
    is_rush: false,
    deadline_days: 14,
  });
  const [pricingResult, setPricingResult] = useState<{
    suggested_price?: number;
    garment_cost?: number;
    print_cost?: number;
    gang_sheet_details?: { design_width_inches?: number; design_height_inches?: number; designs_per_foot?: number; sheet_length_feet?: number; sheet_cost?: number; cost_per_unit?: number };
    bulk_tier_prices?: Record<string, number>;
    profit_margin_percentage?: number;
    confidence_level?: number;
    reasoning?: string;
  } | null>(null);
  const [pricingLoading, setPricingLoading] = useState(false);

  // New section state
  const [designSearch, setDesignSearch] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [orderFilter, setOrderFilter] = useState<OrderFilter>('all');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  // Multi-select for bulk delete (account rows only — guests have no users row).
  const [checkedCustomerIds, setCheckedCustomerIds] = useState<Set<string>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  // Client-side sort + filters over the loaded customer list.
  const [customerSort, setCustomerSort] = useState<{ key: CustomerSortKey; dir: 'asc' | 'desc' }>({ key: 'joined', dir: 'desc' });
  const [customerTypeFilter, setCustomerTypeFilter] = useState<'all' | 'buying' | 'non-buying'>('all');
  const [customerKindFilter, setCustomerKindFilter] = useState<'all' | 'accounts' | 'guests'>('all');
  const [showCustomerForm, setShowCustomerForm] = useState(false);
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null);
  const [customerForm, setCustomerForm] = useState({ name: '', email: '', phone: '', address_street: '', address_city: '', address_state: '', address_zip: '' });
  // CSV bulk import
  const [csvImportOpen, setCsvImportOpen] = useState(false);
  const [csvRows, setCsvRows] = useState<{ name: string; email: string; phone?: string }[]>([]);
  const [csvImporting, setCsvImporting] = useState(false);
  const [csvUpdateExisting, setCsvUpdateExisting] = useState(true);
  const [csvResult, setCsvResult] = useState<Awaited<ReturnType<typeof import('@/lib/api').bulkImportCustomers>> | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);
  const [savingCustomer, setSavingCustomer] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'business' | 'notifications' | 'payment'>('business');
  const [settingsForm, setSettingsForm] = useState<Record<string, string>>({});
  const [settingsSaving, setSettingsSaving] = useState(false);

  // Invoice state
  const [invoiceFilter, setInvoiceFilter] = useState<InvoiceFilter>('all');
  // Free-text search over the invoice list: invoice #, customer, email.
  const [invoiceSearch, setInvoiceSearch] = useState('');
  // Column sort for the invoice table. null keeps the server order (newest
  // first). Clicking a header sorts by it; clicking again flips direction.
  type InvoiceSortKey = 'invoice_number' | 'quote_id' | 'created_at' | 'customer_name' | 'customer_email' | 'total' | 'amount_paid' | 'amount_due' | 'status';
  const [invoiceSort, setInvoiceSort] = useState<{ key: InvoiceSortKey; dir: 'asc' | 'desc' } | null>(null);
  const toggleInvoiceSort = (key: InvoiceSortKey) => setInvoiceSort((cur) =>
    cur?.key === key ? (cur.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: key === 'created_at' || key === 'total' || key === 'amount_paid' || key === 'amount_due' ? 'desc' : 'asc' });
  const [invoiceView, setInvoiceView] = useState<InvoiceView>('list');
  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null);
  // Full invoice record (status / amount_paid / amount_due / payments) for the
  // one being edited. Kept separate from the form fields so the Payments block
  // still renders when the list is filtered and `invoices.find` would miss it.
  const [editingInvoiceFull, setEditingInvoiceFull] = useState<Invoice | null>(null);
  // Quote/order the invoice being built or edited belongs to. Carried from
  // "Convert to invoice" on a quote and from a saved invoice's quote_id so
  // the order number rides along on save and shows in the editor/preview.
  const [invoiceQuoteId, setInvoiceQuoteId] = useState<number | null>(null);
  const [invoiceForm, setInvoiceForm] = useState<{
    customer_name: string;
    customer_email: string;
    customer_phone: string;
    /** Comma-separated while editing; split into an array on save. */
    cc_emails: string;
    customer_address: string;
    items: InvoiceItem[];
    tax: string;
    shipping: string;
    discount: string;
    notes: string;
    due_date: string;
    mockup_id: number | null;
    mockup_preview_url: string | null;
    mockup_preview_url_back: string | null;
    extra_mockups: ExtraMockup[];
  }>({
    customer_name: '', customer_email: '', customer_phone: '', cc_emails: '', customer_address: '',
    items: [{ description: '', quantity: 1, unit_price: 0 }],
    tax: '0', shipping: '0', discount: '0', notes: '', due_date: '',
    mockup_id: null, mockup_preview_url: null, mockup_preview_url_back: null, extra_mockups: [],
  });
  // Orders on file for the customer being invoiced, for the "Order" picker
  // in the editor. Searches by the email typed into the form; the quotes
  // list the dashboard loads is not fetched while the Invoices section is
  // open, so this is its own small query.
  const invoiceOrderEmail = invoiceForm.customer_email.replace(/^mailto:/i, '').trim().toLowerCase();
  const invoiceOrdersQuery = useQuery({
    queryKey: ['admin', 'invoice-orders', invoiceOrderEmail],
    queryFn: () => fetchQuotes('all', invoiceOrderEmail),
    enabled: activeSection === 'invoices' && invoiceView === 'create' && invoiceOrderEmail.includes('@'),
    staleTime: 30000,
  });
  const invoiceOrderOptions = (invoiceOrdersQuery.data ?? [])
    .filter((q: Quote) => (q.customer_email || q.customerEmail || '').toLowerCase() === invoiceOrderEmail)
    .sort((a: Quote, b: Quote) => new Date(b.created_at || b.createdAt).getTime() - new Date(a.created_at || a.createdAt).getTime());

  // When the admin clicks "Create Mockup" on the invoice screen, this flag
  // tells handleSaveMockup to write the resulting mockup id + preview URL
  // back into invoiceForm so the invoice carries the linkage.
  const [mockupAttachToInvoice, setMockupAttachToInvoice] = useState(false);
  // Drives the spinner / disabled state for the "Design Mockup in Studio"
  // launch — covers the save-as-draft round-trip before navigating away.
  const [openingStudio, setOpeningStudio] = useState(false);
  // Print the invoice exactly as the customer sees it: open the public
  // /invoice/view page in a new tab with ?print=1, which fires the print
  // dialog once the invoice and its mockup images have loaded.
  function printInvoice(id: string | number) {
    window.open(`/invoice/view/${id}?print=1`, '_blank', 'noopener');
  }

  // Build invoice line items from a quote. One line per quote item — product,
  // color and the size run in the description, the quote's own quantity and
  // unit price — plus its fee lines. The old conversion collapsed the whole
  // quote into "Custom printing order × qty", so the invoice the customer
  // got never showed what they'd actually ordered.
  function quoteToInvoiceLines(q: Quote): { items: InvoiceItem[]; taxRate: string; shipping: number; discount: number } {
    const items: InvoiceItem[] = [];
    const sizesLabel = (sizes: unknown): string => {
      if (!Array.isArray(sizes)) return '';
      const parts = (sizes as Array<{ size?: string; quantity?: number }>)
        .filter((x) => x && x.size && Number(x.quantity) > 0)
        .map((x) => `${x.size}×${Number(x.quantity)}`);
      return parts.join(', ');
    };
    const rows = Array.isArray(q.items) ? q.items : [];
    for (const it of rows) {
      const isFee = it.item_type === 'fee';
      const fromSizes = Array.isArray(it.sizes)
        ? (it.sizes as Array<{ quantity?: number }>).reduce((n, x) => n + (Number(x?.quantity) || 0), 0)
        : 0;
      const qty = Math.max(1, isFee ? 1 : (fromSizes || Number(it.quantity) || 1));
      const lineTotal = Number(it.line_total);
      const unit = Number.isFinite(Number(it.unit_price)) && Number(it.unit_price) > 0
        ? Number(it.unit_price)
        : (Number.isFinite(lineTotal) && lineTotal > 0 ? +(lineTotal / qty).toFixed(2) : 0);
      const sizeStr = isFee ? '' : sizesLabel(it.sizes);
      const desc = [it.product_name || (isFee ? 'Fee' : 'Custom printing'), !isFee && it.color ? it.color : '', sizeStr ? `(${sizeStr})` : '']
        .filter(Boolean).join(' · ').replace(' · (', ' (');
      items.push({
        description: desc,
        quantity: qty,
        unit_price: unit,
        ...(isFee ? { item_type: 'fee' as const } : {}),
        ...(!isFee && it.color ? { color: String(it.color) } : {}),
      });
    }
    const pb = (q.price_breakdown || null) as PriceBreakdown | null;
    const quoted = Number(q.estimated_price || 0);
    const shipping = Number(pb?.shipping || 0);
    const discount = Number(pb?.discountAmount || 0);
    // Only a priced line set is worth itemizing; otherwise fall back to one
    // line carrying the quoted total so the customer is billed what they
    // were quoted.
    const lineSum = items.reduce((n, it) => n + it.quantity * it.unit_price, 0);
    if (items.length === 0 || lineSum <= 0) {
      const qty = Number(q.quantity || 1);
      return {
        items: [{ description: q.product_name || q.productName || 'Custom printing order', quantity: qty, unit_price: qty > 0 ? +(quoted / qty).toFixed(2) : 0 }],
        taxRate: '0', shipping: 0, discount: 0,
      };
    }
    const taxRate = pb && !pb.taxExempt && Number.isFinite(Number(pb.taxRate)) && Number(pb.taxRate) > 0
      ? String(Number(pb.taxRate) <= 1 ? +(Number(pb.taxRate) * 100).toFixed(4) : Number(pb.taxRate))
      : '0';
    const tax = +(lineSum * (parseFloat(taxRate) / 100)).toFixed(2);
    const computed = +(lineSum + tax + shipping - discount).toFixed(2);
    // The quoted figure is the promise; reconcile any gap (print setup
    // priced outside the lines, rounding) as a visible line rather than
    // silently billing a different total.
    const gap = +(quoted - computed).toFixed(2);
    if (quoted > 0 && Math.abs(gap) >= 0.05) {
      items.push({ description: gap > 0 ? 'Printing & setup (per quote)' : 'Quote adjustment', quantity: 1, unit_price: +(gap / (1 + parseFloat(taxRate) / 100)).toFixed(2), item_type: 'fee' });
    }
    return { items, taxRate, shipping, discount };
  }

  async function convertQuoteToInvoice(q: Quote) {
    // Accepting a quote already books an invoice (the Stripe deposit webhook
    // writes one), so "Invoice" on an accepted quote must OPEN that bill,
    // not mint a second one next to it.
    let existing: Invoice | undefined = invoiceByQuoteId.get(Number(q.id));
    if (!existing) {
      try {
        const all = await fetchInvoices('all');
        existing = all.find((inv) => inv.quote_id != null && Number(inv.quote_id) === Number(q.id));
      } catch { /* fall through and build a fresh one */ }
    }
    if (existing) {
      setActiveSection('invoices');
      openInvoiceEditor(existing);
      toast(`Opened ${existing.invoice_number} — this order already has an invoice`);
      return;
    }

    const lines = quoteToInvoiceLines(q);
    setInvoiceForm({
      customer_name: q.customer_name || q.customerName || '',
      customer_email: q.customer_email || q.customerEmail || '',
      customer_phone: q.customer_phone || q.customerPhone || '',
      cc_emails: (q.cc_emails || []).join(', '),
      customer_address: '',
      items: lines.items,
      tax: '0', shipping: String(lines.shipping || 0), discount: String(lines.discount || 0),
      notes: q.notes || '',
      due_date: '',
      mockup_id: null, mockup_preview_url: null, mockup_preview_url_back: null, extra_mockups: [],
    });
    // The auto-recompute effect derives tax from this rate × the line
    // subtotal, so the quote's own rate reproduces its tax exactly; a quote
    // with no breakdown stays tax-inclusive at 0% (quote #215 once picked up
    // $147.85 of phantom tax from the default rate).
    setInvoiceTaxRate(lines.taxRate);
    // A quote accepted with a deposit opens its invoice half-paid; the server
    // seeds the payment on save, so no deposit ask on top of it.
    setInvoiceRequireDeposit(!q.accepted_at);
    setInvoiceQuoteId(Number(q.id) || null);
    setActiveSection('invoices');
    setInvoiceView('create');
    toast(`Quote #${q.id} loaded — review and Save & Send`);
  }

  const [invoiceTaxRate, setInvoiceTaxRate] = useState(DEFAULT_INVOICE_TAX_RATE);
  const [invoiceRequireDeposit, setInvoiceRequireDeposit] = useState(true);
  const [invoiceDepositPercent, setInvoiceDepositPercent] = useState('50');
  const [previewInvoice, setPreviewInvoice] = useState<CreateInvoiceData | null>(null);
  const [invoiceProductSearch, setInvoiceProductSearch] = useState('');
  // Which line-item row (if any) is driving catalog autocomplete from its
  // Description cell. The row's description text doubles as the search term.
  const [invoiceLineSearchIdx, setInvoiceLineSearchIdx] = useState<number | null>(null);
  const [invoiceShipTo, setInvoiceShipTo] = useState({ name: '', street: '', city: '', state: '', zip: '' });
  const [invoiceCustomerSuggestOpen, setInvoiceCustomerSuggestOpen] = useState(false);
  const [productConfig, setProductConfig] = useState<null | { product: Product; unitPrice: number; weightOz: number; color: string; sizeQtys: Record<string, string>; sizes: string[]; colorNames: string[]; replaceIdx: number | null; sizeCosts: Record<string, number> | null }>(null);
  const [shippingRates, setShippingRates] = useState<{ id: string; carrier: string; service: string; rate: string; deliveryDays: number | null }[]>([]);
  const [loadingRates, setLoadingRates] = useState(false);
  const [ratesError, setRatesError] = useState('');
  const [recordPaymentInvoice, setRecordPaymentInvoice] = useState<Invoice | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  // Deliberate overpayment. The server refuses anything that takes an invoice
  // past its total unless this is set — two invoices drifted that way by
  // recording a Stripe payment a second time by hand.
  const [allowOverpay, setAllowOverpay] = useState(false);

  // Quote/Order detail drawer state
  const [detailQuote, setDetailQuote] = useState<Quote | Order | null>(null);
  // Converted-to-embroidery quotes price in the embroidery panel; the
  // generic line-items editor, stale quote pricing and Studio mockup
  // buttons just contradict it (Kevin 2026-10-06, "too many non working
  // buttons and redundancy"). Same query key as QuoteEmbroiderySection,
  // so this rides its cache.
  const detailEmbroidery = useQuery({
    queryKey: ['embroidery-requests', 'by-quote', Number(detailQuote?.id)],
    queryFn: () => fetchEmbroideryRequestsByQuote(Number(detailQuote!.id)),
    enabled: !!detailQuote,
  });
  const detailHasEmbroidery = ((detailEmbroidery.data as Array<{ status: string }> | undefined) ?? [])
    .some((r) => r.status !== 'superseded');
  // Mobile quote cards default COLLAPSED (Kevin 2026-10-06: more quotes on
  // screen without scrolling). The chevron expands one card; tapping the
  // card still opens the detail drawer.
  const [expandedQuoteCards, setExpandedQuoteCards] = useState<Set<string>>(new Set());
  const toggleQuoteCard = (id: string) => setExpandedQuoteCards((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const [adminNotesDraft, setAdminNotesDraft] = useState('');
  const [adminNotesSaving, setAdminNotesSaving] = useState(false);
  const [mockupPickerOpen, setMockupPickerOpen] = useState(false);
  // What the picker attaches to: the open quote's primary mockup, the open
  // quote's extra mockups, or the invoice editor's extra mockups.
  const [mockupPickerFor, setMockupPickerFor] = useState<'quote-primary' | 'quote-extra' | 'invoice'>('quote-primary');
  const [mockupPickerSearch, setMockupPickerSearch] = useState('');
  const [mockupAttaching, setMockupAttaching] = useState(false);
  const mockupPickerQuery = useQuery({
    queryKey: ['mockups', 'picker'],
    queryFn: () => fetchMockups(),
    enabled: mockupPickerOpen,
    // Same reason as mockupsQuery: picking a mockup you just designed is
    // the common case, so the picker must never serve a stale list.
    staleTime: 0,
    refetchOnMount: 'always',
  });

  // AI helpers (DeepSeek)
  const [aiTriage, setAiTriage] = useState<QuoteTriage | null>(null);
  const [aiTriageLoading, setAiTriageLoading] = useState(false);
  const [aiDraft, setAiDraft] = useState<DraftReply | null>(null);
  const [aiDraftLoading, setAiDraftLoading] = useState(false);
  const [aiDraftQuestion, setAiDraftQuestion] = useState('');
  // Body handed to the quote drawer's email composer (e.g. "Use in email"
  // on an AI draft). Bumping the key re-opens the composer with new text.
  const [emailPrefill, setEmailPrefill] = useState<{ body: string; key: number } | null>(null);
  const [aiPriceResult, setAiPriceResult] = useState<PriceSuggestion | null>(null);
  const [aiPriceLoading, setAiPriceLoading] = useState(false);

  // Reset AI state when drawer opens a different quote
  useEffect(() => {
    setAiTriage(null);
    setAiDraft(null);
    setAiDraftQuestion('');
    setAiPriceResult(null);
  }, [detailQuote?.id]);

  // Hydrate the drawer with the full quote when it was opened from a slim
  // list payload: /admin/orders rows carry no `items` (and other detail
  // fields), which left the line-items editor showing no products at all.
  useEffect(() => {
    const id = detailQuote?.id;
    if (!id) return;
    if (Array.isArray((detailQuote as Quote).items)) return; // already full
    let alive = true;
    fetchQuote(String(id))
      .then((full) => {
        if (!alive) return;
        setDetailQuote((prev) => (prev && 'id' in prev && prev.id === id ? { ...prev, ...full } : prev));
      })
      .catch(() => { /* drawer still shows the slim fields */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailQuote?.id]);

  // Reset admin notes draft when a new quote is opened
  useEffect(() => {
    if (detailQuote) {
      const notes = (detailQuote as { admin_notes?: string | null }).admin_notes || '';
      setAdminNotesDraft(notes);
    }
  }, [detailQuote]);

  // Send Price modal state
  // S&S-style product dossier modal on the Products list.
  const [detailProductId, setDetailProductId] = useState<string | null>(null);
  const [priceModalQuote, setPriceModalQuote] = useState<Quote | null>(null);
  // Line-items editor inside the price modal — auto-opened when the quote
  // has no catalog product linked (e.g. "Custom: Other" wizard quotes), so
  // the admin can attach the product they'll actually be quoting.
  const [priceItemsOpen, setPriceItemsOpen] = useState(false);
  const [, setPriceBase] = useState('');
  const [, setPricePrinting] = useState('');
  const [priceDesignFee, setPriceDesignFee] = useState('0');
  const [priceDiscountPct, setPriceDiscountPct] = useState('0');
  const [priceDiscountReason, setPriceDiscountReason] = useState('');
  const [costStyleQ, setCostStyleQ] = useState('');
  const [costColor, setCostColor] = useState('');
  const [costLoading, setCostLoading] = useState(false);
  const [costData, setCostData] = useState<null | {
    style: { name: string; brand: string; style_number: string };
    resolved_from?: string;
    colors: string[];
    sizes: Record<string, { cost: number; regular: number; sale_expires: string | null }>;
  }>(null);
  const [costError, setCostError] = useState('');
  // Per-line live blank costs, auto-detected from each item's description
  // (style numbers like "Gildan 18500") — refreshes as items change.
  const [invLineCosts, setInvLineCosts] = useState<Array<{
    style: { ss_id: string; brand: string; style_number: string } | null;
    cost: number | null; sale_expires?: string | null;
  }>>([]);
  const [invCostLoading, setInvCostLoading] = useState(false);
  // Rows whose size/color was just edited: refill their Price from the next
  // live-cost result even if they already had one (a size change means the
  // old price is stale).
  const invRepriceRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    const items = invoiceForm.items;
    if (invoiceView !== 'create' || items.length === 0) { setInvLineCosts([]); return; }
    const t = setTimeout(async () => {
      setInvCostLoading(true);
      try {
        const res = await fetch('/api/quotes/admin/live-cost/lines', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
          // Fee lines are sent blank so 'Shipping' or 'Rush Fee' can't match a
          // catalog style and get a blank's cost and markup.
          body: JSON.stringify({ lines: items.map((it) => (it.item_type === 'fee' ? { description: '' } : { description: it.description, size: it.size, color: it.color })) }),
        });
        if (res.ok) {
          const lines = (await res.json()).lines as Array<{
            style: { ss_id: string; brand: string; style_number: string } | null;
            cost: number | null; sale_expires?: string | null;
          }>;
          setInvLineCosts(lines);
          // Keep each row's wholesale cost current, and fill Price (sell,
          // standard markup over cost) on rows still at $0 or flagged for
          // reprice. Manually priced rows keep their price.
          setInvoiceForm((prev) => {
            let changed = false;
            const next = prev.items.map((it, i) => {
              const cost = lines[i]?.cost;
              if (cost == null || cost <= 0) return it;
              const out = { ...it };
              if (it.cost !== cost) { out.cost = cost; changed = true; }
              const sell = +(cost * STANDARD_MARKUP).toFixed(2);
              if ((!it.unit_price || invRepriceRef.current.has(i)) && it.unit_price !== sell) {
                out.unit_price = sell; changed = true;
              }
              return changed ? out : it;
            });
            invRepriceRef.current.clear();
            return changed ? { ...prev, items: next } : prev;
          });
        }
      } catch { /* best effort */ }
      setInvCostLoading(false);
    }, 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceView, JSON.stringify(invoiceForm.items.map((it) => [it.description, it.size, it.color]))]);

  // styleQ mode = manual override; quoteId mode = server resolves the style
  // from the quote itself (linked product -> picked style -> tier default).
  async function fetchLiveCost(styleQ: string, color: string, quoteId?: string | number) {
    if (!quoteId && styleQ.trim().length < 2) return;
    setCostLoading(true);
    setCostError('');
    try {
      const params = quoteId && !styleQ.trim()
        ? `quote_id=${quoteId}&color=${encodeURIComponent(color.trim())}`
        : `styleQ=${encodeURIComponent(styleQ.trim())}&color=${encodeURIComponent(color.trim())}`;
      const res = await fetch(`/api/quotes/admin/live-cost?${params}`, { headers: { Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` } });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || `lookup failed (${res.status})`);
      setCostData(d);
    } catch (e: any) {
      setCostData(null);
      setCostError(e?.message || 'Cost lookup failed');
    } finally {
      setCostLoading(false);
    }
  }

  // Map a quote size label to the S&S size row (handles 2X vs 2XL etc).
  function costForSize(size: string): number | null {
    if (!costData) return null;
    const norm = (x: string) => x.toUpperCase().replace(/^([0-9])X$/, '$1XL').trim();
    const want = norm(size);
    for (const [k, v] of Object.entries(costData.sizes)) {
      if (norm(k) === want) return v.cost;
    }
    return null;
  }
  const [priceRushFee, setPriceRushFee] = useState('0');
  const [priceShipping, setPriceShipping] = useState('0');
  const [priceTaxExempt, setPriceTaxExempt] = useState(false);
  const [priceMessage, setPriceMessage] = useState('');
  const TAX_RATE = 0.0775; // Fairburn, GA combined sales tax
  // House rule: garments sell at 70% over wholesale unless a custom_price
  // says otherwise. Feeds the invoice Price prefill next to the Cost column.
  // Named and shared now — see client/src/lib/pricing.ts. Value unchanged.
  const STANDARD_MARKUP = QUOTE_MARKUP;
  // Gang-sheet calculator inputs
  const [calcOpen, setCalcOpen] = useState(false);
  const [calcGraphicW, setCalcGraphicW] = useState('10');
  const [calcGraphicH, setCalcGraphicH] = useState('12');
  const [calcTier, setCalcTier] = useState<'standard' | 'rush' | 'hotRush'>('standard');
  const [calcSetupFee, setCalcSetupFee] = useState('0');
  const [calcTaxRate, setCalcTaxRate] = useState('8');
  const [calcBreakdown, setCalcBreakdown] = useState<Awaited<ReturnType<typeof import('@/lib/api').calculateQuotePrice>> | null>(null);
  const [calcError, setCalcError] = useState<string | null>(null);
  const [calcLoading, setCalcLoading] = useState(false);
  const [sizeMarkups, setSizeMarkups] = useState<Record<string, string>>({});

  // Blog state
  const [blogView, setBlogView] = useState<'list' | 'editor' | 'ai'>('list');
  const [aiBlogForm, setAiBlogForm] = useState({ topic: '', keywords: '', tone: 'educational', length: 'medium' });
  const [aiBlogLoading, setAiBlogLoading] = useState(false);
  const [igPost, setIgPost] = useState<{ caption?: string; hashtags?: string; full_post?: string; image_url?: string } | null>(null);
  const [igLoading, setIgLoading] = useState(false);
  const [aiBlogResult, setAiBlogResult] = useState<{ title?: string; meta_description?: string; slug_suggestion?: string; outline?: string[]; full_html_content?: string; saved?: { id: number; slug: string; title: string } } | null>(null);
  const [editingPost, setEditingPost] = useState<BlogPost | null>(null);
  const [blogForm, setBlogForm] = useState({
    title: '',
    slug: '',
    excerpt: '',
    cover_image: '',
    tags: '',
    content: '',
    meta_title: '',
    meta_description: '',
  });

  // Category form state
  const [catName, setCatName] = useState('');
  const [catParent, setCatParent] = useState('');
  const [catDesc, setCatDesc] = useState('');

  // Auth check — verify token is valid, redirect if expired
  useEffect(() => {
    const token = localStorage.getItem('tsb_token');
    if (!token) {
      navigate('/auth');
      return;
    }
    // Verify token is still valid with a lightweight API call
    fetch('/api/quotes', { headers: { Authorization: `Bearer ${token}` } })
      .then(res => {
        if (res.status === 401) {
          localStorage.removeItem('tsb_token');
          navigate('/auth');
        }
      })
      .catch(() => {});
  }, [navigate]);

  function handleSignOut() {
    localStorage.removeItem('tsb_token');
    navigate('/auth');
  }

  // Queries
  const countsQuery = useQuery({
    queryKey: ['admin', 'counts'],
    queryFn: fetchAdminCounts,
    refetchInterval: 30000, // refresh every 30s
  });

  // Unread customer texts — drives the Texts nav badge. Polls on the same
  // cadence as the pipeline counts so a reply surfaces without a reload.
  const smsUnreadQuery = useQuery({
    queryKey: ['admin', 'sms-unread'],
    queryFn: fetchSmsUnreadCount,
    refetchInterval: 30000,
  });
  const unreadTexts = Number(smsUnreadQuery.data?.unread || 0);

  const quotesQuery = useQuery({
    queryKey: ['admin', 'quotes', quoteFilter, quoteSearch, quoteSort],
    queryFn: () => fetchQuotes(quoteFilter, quoteSearch, quoteSort),
    enabled: activeSection === 'dashboard' || activeSection === 'quotes',
    staleTime: 10000, // 10 seconds for admin
    refetchOnWindowFocus: true,
  });

  // Non-responsive archive rollup + non-buying customer list — only loaded
  // while the Archived tab is open.
  const archiveTabOpen = (activeSection === 'dashboard' || activeSection === 'quotes') && quoteFilter === 'archived';
  const archiveAnalyticsQuery = useQuery({
    queryKey: ['admin', 'archive-analytics'],
    queryFn: fetchQuoteArchiveAnalytics,
    enabled: archiveTabOpen,
    staleTime: 60000,
  });
  const nonBuyingQuery = useQuery({
    queryKey: ['admin', 'non-buying'],
    queryFn: fetchNonBuyingCustomers,
    enabled: archiveTabOpen,
    staleTime: 60000,
  });

  // Gang sheet (DTF) orders — dashboard only. They are a separate table with
  // a separate admin page, which is exactly why a paid one could not be found
  // here: the dashboard promises "quotes, accepted orders, and completed jobs
  // in one list" and was showing only quotes.
  const gangSheetOrdersQuery = useQuery({
    queryKey: ['admin', 'gang-sheet-orders'],
    queryFn: fetchGangSheetOrders,
    // Both, and 'quotes' is the one that matters: the screen headed
    // "Dashboard" in the UI is section 'quotes' internally (the sidebar label
    // and the section id disagree). Gating on 'dashboard' alone meant the
    // query never ran on the page it was written for.
    enabled: activeSection === 'dashboard' || activeSection === 'quotes',
    staleTime: 10000,
    refetchOnWindowFocus: true,
  });

  // Storefront (group/fundraiser store) orders — same story as gang sheets,
  // and the reason Sensory Seasons order #11 sat unseen for two days (Doc,
  // 2026-12-02): it was captured into store_orders, which has its own admin
  // page, so the list that promises "accepted orders in one list" never
  // carried it. 'all', not 'open': a shipped store order still has to be
  // findable here, exactly like a completed quote.
  const storeOrdersPipelineQuery = useQuery({
    queryKey: ['admin', 'pipeline-store-orders'],
    queryFn: () => fetchAdminStoreOrders('all'),
    enabled: activeSection === 'dashboard' || activeSection === 'quotes',
    staleTime: 10000,
    refetchOnWindowFocus: true,
  });

  // In-progress invoices ride in the pipeline list too (Kevin 2026-09-12):
  // the Invoices section stays separate for bookkeeping, but work-to-be-done
  // has to be visible on one screen.
  const pipelineInvoicesQuery = useQuery({
    queryKey: ['admin', 'pipeline-invoices'],
    queryFn: () => fetchInvoices(),
    enabled: activeSection === 'dashboard' || activeSection === 'quotes',
    staleTime: 10000,
    refetchOnWindowFocus: true,
  });

  const productsQuery = useQuery({
    queryKey: ['admin', 'products', productSearch, productPage],
    queryFn: () => fetchAdminProducts(productSearch, productPage),
    enabled: activeSection === 'products' || activeSection === 'mockups' || activeSection === 'invoices',
  });

  const categoriesQuery = useQuery({
    queryKey: ['admin', 'categories'],
    queryFn: fetchCategories,
    enabled: activeSection === 'categories' || activeSection === 'dashboard',
  });

  const designsQuery = useQuery({
    queryKey: ['admin', 'customer-designs', designSearch],
    queryFn: () => fetchCustomerDesigns(designSearch),
    enabled: activeSection === 'designs',
  });

  const customersQuery = useQuery({
    queryKey: ['admin', 'customers', customerSearch],
    queryFn: () => fetchCustomers(customerSearch),
    enabled: activeSection === 'customers' || activeSection === 'invoices' || activeSection === 'mockups',
  });

  const customerDetailQuery = useQuery({
    queryKey: ['admin', 'customer', selectedCustomerId],
    queryFn: () => fetchCustomer(selectedCustomerId!),
    enabled: !!selectedCustomerId,
  });

  const ordersQuery = useQuery({
    queryKey: ['admin', 'orders', orderFilter, orderSearch, orderSort],
    queryFn: () => fetchOrders(orderFilter, orderSearch, orderSort),
    enabled: activeSection === 'orders',
  });

  const invoicesQuery = useQuery({
    queryKey: ['admin', 'invoices', invoiceFilter],
    queryFn: () => fetchInvoices(invoiceFilter),
    enabled: activeSection === 'invoices',
  });

  // One shared catalog search feeds both the "Add Products from Catalog" box
  // and the per-line Description autocomplete (whichever is active).
  const invoiceProductSearchTerm = invoiceLineSearchIdx != null
    ? (invoiceForm.items[invoiceLineSearchIdx]?.item_type === 'fee' ? '' : (invoiceForm.items[invoiceLineSearchIdx]?.description || ''))
    : invoiceProductSearch;
  const invoiceProductsQuery = useQuery({
    queryKey: ['admin', 'invoice-products', invoiceProductSearchTerm],
    queryFn: () => fetchAdminProducts(invoiceProductSearchTerm),
    enabled: activeSection === 'invoices' && invoiceView === 'create' && invoiceProductSearchTerm.length >= 2,
  });

  const customProductsQuery = useQuery({
    queryKey: ['admin', 'custom-products'],
    queryFn: fetchCustomProducts,
    enabled: activeSection === 'invoices' || activeSection === 'products',
  });

  const blogPostsQuery = useQuery({
    queryKey: ['admin', 'blog-posts'],
    queryFn: fetchAdminBlogPosts,
    enabled: activeSection === 'blog',
  });

  const { data: settingsData } = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: fetchSettings,
    enabled: activeSection === 'settings',
  });

  // Embroidery jobs
  const embroideryQuery = useQuery({
    queryKey: ['embroidery-jobs'],
    queryFn: () => fetchEmbroideryJobs(),
    enabled: activeSection === 'embroidery',
  });
  const [embroideryUploadOpen, setEmbroideryUploadOpen] = useState(false);
  const [embroideryForm, setEmbroideryForm] = useState({ name: '', notes: '', file: null as File | null, colors: '' });
  const [embroideryBusy, setEmbroideryBusy] = useState(false);
  const [dstUploadForId, setDstUploadForId] = useState<number | null>(null);

  // Mockups
  const mockupsQuery = useQuery({
    queryKey: ['mockups'],
    queryFn: () => fetchMockups(),
    enabled: activeSection === 'mockups',
    // Design Studio saves with a raw fetch and never invalidates this key,
    // so the app-wide 5-minute staleTime left a just-saved mockup missing
    // from the grid with no way to force it back short of a reload.
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
  // Which mockups are already live on TSB Direct — flips the grid button
  // from "Add to TSB Direct" to "✓ Added".
  const publishedMockupIdsQuery = useQuery({
    queryKey: ['admin', 'tsb-direct-mockup-ids'],
    queryFn: fetchTsbDirectPublishedMockupIds,
    enabled: activeSection === 'mockups',
  });
  const publishedMockupIds = new Set(publishedMockupIdsQuery.data?.mockup_ids ?? []);
  const publishedByMockupId = new Map(
    (publishedMockupIdsQuery.data?.products ?? []).map((p) => [p.mockup_id, p]),
  );
  const tsbDirectCollections = publishedMockupIdsQuery.data?.collections ?? [];
  const tsbDirectStoreId = publishedMockupIdsQuery.data?.store_id ?? null;
  const [mockupModalOpen, setMockupModalOpen] = useState(false);
  // Mockups grid toolbar — search matches name/customer/product; status
  // chips and sort are applied client-side (the list is already loaded).
  const [mockupSearch, setMockupSearch] = useState('');
  const [mockupStatusFilter, setMockupStatusFilter] = useState<'all' | Mockup['status']>('all');
  const [mockupSortOrder, setMockupSortOrder] = useState<'newest' | 'oldest' | 'name'>('newest');
  // "Add to TSB Direct" — publish a mockup as a store product via the
  // group-stores from-mockup endpoint.
  const [storeMockupTarget, setStoreMockupTarget] = useState<Mockup | null>(null);
  // Mockup whose details modal (name / status / customer / notes) is open.
  const [detailsMockupTarget, setDetailsMockupTarget] = useState<Mockup | null>(null);
  // How many cards of the filtered grid are rendered. 117 mockups × up to
  // four full-resolution Spaces screenshots each is what made this page crawl;
  // the browser only has to decode a page at a time now.
  const MOCKUP_PAGE_SIZE = 24;
  const [mockupVisibleCount, setMockupVisibleCount] = useState(MOCKUP_PAGE_SIZE);
  // A new search/filter/sort is a new list — start it back at page one so
  // "Show more" doesn't silently leave you 90 cards deep in a 3-card result.
  useEffect(() => {
    setMockupVisibleCount(MOCKUP_PAGE_SIZE);
  }, [mockupSearch, mockupStatusFilter, mockupSortOrder]);
  // Default decoration placement per garment type, in % of the product
  // photo — chest for tees/fleece, front panel for headwear, left chest
  // for polos/outerwear. Seeded when a product is picked; the sliders
  // still allow free adjustment afterwards.
  const defaultPlacementFor = (category?: string | null, name?: string | null) => {
    const c = (category || '').toLowerCase();
    const n = (name || '').toLowerCase();
    if (c.includes('headwear') || /\bcaps?\b|\bhats?\b|beanie|visor/.test(n)) return { x: 36, y: 34, width: 28 };
    if (c.includes('hood')) return { x: 34, y: 30, width: 32 };
    if (c.includes('fleece') && c.includes('crew')) return { x: 32, y: 28, width: 36 };
    if (c.includes('polos') || c.includes('outerwear') || c.includes('wovens')) return { x: 56, y: 26, width: 14 };
    if (c.includes('bags')) return { x: 33, y: 36, width: 34 };
    if (c.includes('bottoms')) return { x: 55, y: 18, width: 12 };
    if (c.includes('t-shirts')) return { x: 32, y: 26, width: 36 };
    return { x: 35, y: 30, width: 30 };
  };
  const [mockupForm, setMockupForm] = useState<{
    name: string;
    customer_id: string;
    customer_email: string;
    customer_name: string;
    product_id: string;
    graphic_url: string;
    graphicFile: File | null;
    notes: string;
    placement: { x: number; y: number; width: number };
  }>({ name: '', customer_id: '', customer_email: '', customer_name: '', product_id: '', graphic_url: '', graphicFile: null, notes: '', placement: { x: 35, y: 30, width: 30 } });
  const [mockupBusy, setMockupBusy] = useState(false);
  // Type-ahead filter for the New Mockup modal's product picker (replaces
  // the giant dropdown of every product).
  const [mockupProductSearch, setMockupProductSearch] = useState('');
  // "Browse media" toggle inside the New Mockup modal — surfaces both the
  // admin Art Library and customer-uploaded designs so the admin doesn't
  // have to re-upload a graphic that already exists on the site.
  const [mockupBrowseOpen, setMockupBrowseOpen] = useState(false);
  const [mockupBrowseSearch, setMockupBrowseSearch] = useState('');

  // Server-side search for the New Mockup modal's product picker. The shared
  // productsQuery only returns the first page (50 rows), so filtering it
  // client-side missed most of the catalog. Separate query hits the search
  // endpoint directly with the typed term.
  const mockupProductsQuery = useQuery({
    queryKey: ['admin', 'mockup-products', mockupProductSearch],
    queryFn: () => fetchAdminProducts(mockupProductSearch),
    enabled: mockupModalOpen && mockupProductSearch.trim().length >= 2,
  });

  // Media browser inside the New Mockup modal. Two parallel queries so a
  // single search box pulls from both the admin Art Library and the
  // customer-uploaded graphics. Both endpoints accept ?search.
  const mockupBrowseLibraryQuery = useQuery({
    queryKey: ['admin', 'mockup-browse-library', mockupBrowseSearch],
    queryFn: () => fetchDesignsLibrary(mockupBrowseSearch),
    enabled: mockupModalOpen && mockupBrowseOpen,
  });
  const mockupBrowseCustomerQuery = useQuery({
    queryKey: ['admin', 'mockup-browse-customer', mockupBrowseSearch],
    queryFn: () => fetchCustomerDesigns(mockupBrowseSearch),
    enabled: mockupModalOpen && mockupBrowseOpen,
  });
  const [mockupAfterSend, setMockupAfterSend] = useState<string | null>(null);
  const [shareMockupTarget, setShareMockupTarget] = useState<Mockup | null>(null);
  const [editingMockup, setEditingMockup] = useState<Mockup | null>(null);

  // Load settings into form when fetched
  useEffect(() => {
    if (settingsData && Object.keys(settingsForm).length === 0) {
      setSettingsForm(settingsData);
    }
  }, [settingsData, settingsForm]);

  const handleSettingsChange = (key: string, value: string) => {
    setSettingsForm(prev => ({ ...prev, [key]: value }));
  };

  const handleSaveSettings = async () => {
    setSettingsSaving(true);
    try {
      await updateSettings(settingsForm);
      queryClient.invalidateQueries({ queryKey: ['admin', 'settings'] });
      alert('Settings saved!');
    } catch {
      alert('Failed to save settings');
    } finally {
      setSettingsSaving(false);
    }
  };

  // Blog helpers
  function resetBlogForm() {
    setBlogForm({ title: '', slug: '', excerpt: '', cover_image: '', tags: '', content: '', meta_title: '', meta_description: '' });
    setEditingPost(null);
  }

  function blogSlugify(text: string) {
    return text.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^\w-]+/g, '').replace(/--+/g, '-');
  }

  function handleBlogTitleChange(title: string) {
    setBlogForm(prev => ({
      ...prev,
      title,
      slug: editingPost ? prev.slug : blogSlugify(title),
    }));
  }

  function handleEditPost(post: BlogPost) {
    setEditingPost(post);
    setBlogForm({
      title: post.title,
      slug: post.slug,
      excerpt: post.excerpt || '',
      cover_image: post.cover_image || '',
      tags: post.tags?.join(', ') || '',
      content: post.content || '',
      meta_title: post.meta_title || '',
      meta_description: post.meta_description || '',
    });
    setBlogView('editor');
  }

  function handleSaveBlogPost(status: 'draft' | 'published') {
    const payload = {
      title: blogForm.title,
      slug: blogForm.slug,
      excerpt: blogForm.excerpt || undefined,
      cover_image: blogForm.cover_image || undefined,
      tags: typeof blogForm.tags === 'string' ? (blogForm.tags as string).split(',').map((t: string) => t.trim()).filter(Boolean) : blogForm.tags,
      content: blogForm.content,
      meta_title: blogForm.meta_title || undefined,
      meta_description: blogForm.meta_description || undefined,
      status,
    };
    if (editingPost) {
      updateBlogMutation.mutate({ id: editingPost.id, data: payload });
    } else {
      createBlogMutation.mutate(payload);
    }
  }

  // Mutations
  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => updateQuoteStatus(id, status),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
      setOpenActionMenu(null);
    },
  });

  // Due date (quotes.date_needed) straight from the list — the shop sets a
  // deadline the moment a job comes in, without opening the quote.
  const dueDateMutation = useMutation({
    mutationFn: ({ id, date }: { id: string; date: string | null }) => updateQuoteDueDate(id, date),
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
      toast(vars.date ? 'Due date set' : 'Due date cleared');
    },
    onError: () => toast('Could not save the due date'),
  });

  // Production sub-stage toggles (blanks / print / press / delivered).
  // Doesn't close the menu — the admin often ticks several in a row.
  const productionStepMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Parameters<typeof setQuoteProductionStep>[1] }) =>
      setQuoteProductionStep(id, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
    },
  });

  // Completing a job goes through /fulfill, the same endpoint the order
  // detail page uses. The Actions menu used to post production-step
  // { delivered } instead, which set status='completed' but stamped no
  // picked_up_at/shipped_at, sent the customer nothing, and never fired the
  // review request — so whether a customer heard that their order was done
  // depended on which screen it was closed from.
  const fulfillMutation = useMutation({
    mutationFn: ({ id, method }: { id: string; method: 'pickup' | 'delivery' | 'ship' }) =>
      fetch(`/api/quotes/admin/${id}/fulfill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token')}` },
        body: JSON.stringify({ method }),
      }).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      }),
    onSuccess: (_d, v) => {
      toast(v.method === 'ship' ? 'Marked mailed — customer notified'
        : v.method === 'delivery' ? 'Marked delivered — customer notified'
        : 'Marked picked up — customer notified');
      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
    },
    onError: () => toast('Could not complete the order', 'error'),
  });

  const syncMutation = useMutation({
    mutationFn: syncProducts,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'products'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
    },
  });

  const createCatMutation = useMutation({
    mutationFn: createCategory,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'categories'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
      setCatName('');
      setCatParent('');
      setCatDesc('');
    },
  });

  const deleteCatMutation = useMutation({
    mutationFn: deleteCategory,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'categories'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
    },
  });

  const deleteQuoteMutation = useMutation({
    mutationFn: deleteQuote,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'orders'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
      setOpenActionMenu(null);
    },
    onError: (err: Error) => {
      alert('Failed to delete quote: ' + err.message);
    },
  });

  const deleteDesignMutation = useMutation({
    mutationFn: deleteDesign,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'customer-designs'] });
    },
  });

  // Adds EVERY file the customer attached, not just design_url. This used to
  // read `design_url || mockup_image_url` and so quietly dropped every upload
  // after the first — a four-file quote put one file in the library and gave
  // no hint the others existed. For picking individual files, the Art column's
  // thumbnail opens QuoteFilesModal.
  // Upload graphics from the admin's computer straight onto a quote: each
  // file goes to Spaces via /api/quotes/upload-design, then the quote's
  // design_url (if empty) / extra_design_urls are patched to include them.
  const [uploadingQuoteGraphic, setUploadingQuoteGraphic] = useState(false);
  async function uploadQuoteGraphics(q: Quote, files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploadingQuoteGraphic(true);
    try {
      const urls: string[] = [];
      for (const f of Array.from(files)) {
        const dataUrl: string = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result as string);
          r.onerror = () => reject(new Error(`Could not read ${f.name}`));
          r.readAsDataURL(f);
        });
        const resp = await fetch('/api/quotes/upload-design', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageBase64: dataUrl, filename: f.name, customerEmail: q.customer_email || 'admin-upload' }),
        });
        const d = await resp.json().catch(() => ({}));
        if (!resp.ok || !d.url) throw new Error(d.error || `Upload failed for ${f.name}`);
        urls.push(d.url);
      }
      const body = q.design_url
        ? { add_extra_urls: urls }
        : { design_url: urls[0], add_extra_urls: urls.slice(1) };
      const patch = await fetch(`/api/quotes/admin/${q.id}/design-url`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
        body: JSON.stringify(body),
      });
      const pd = await patch.json().catch(() => ({}));
      if (!patch.ok) throw new Error(pd.error || 'Could not attach graphics to the quote');
      // Refresh the open drawer + list so the new art shows immediately.
      setDetailQuote((prev) => (prev && 'id' in prev && prev.id === q.id
        ? { ...prev, design_url: pd.design_url, extra_design_urls: pd.extra_design_urls }
        : prev));
      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
      toast(`${urls.length} graphic${urls.length === 1 ? '' : 's'} added to quote #${q.id}`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      setUploadingQuoteGraphic(false);
    }
  }

  // Detach one uploaded graphic (primary design_url or an extra) from a
  // quote — the undo for an accidental "Upload graphics". The file stays in
  // Spaces; only the quote's reference is removed.
  async function removeQuoteGraphic(q: Quote, url: string) {
    try {
      const r = await fetch(`/api/quotes/admin/${q.id}/design-url`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
        body: JSON.stringify({ url }),
      });
      const upd = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((upd as { error?: string }).error || 'Remove failed');
      setDetailQuote(upd as Quote);
      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Remove failed', 'error');
    }
  }

  // Detach the primary mockup (front/back pair) from a quote. The server
  // promotes the first extra mockup to primary if one exists; the Studio
  // mockup row itself is kept.
  async function removeQuotePrimaryMockup(q: Quote) {
    try {
      const r = await fetch(`/api/quotes/admin/${q.id}/mockup`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
      });
      const upd = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((upd as { error?: string }).error || 'Remove failed');
      setDetailQuote(upd as Quote);
      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Remove failed', 'error');
    }
  }

  // Email the customer the approval link for the quote's Studio mockup.
  // The server finds the newest quote-linked mockup and reuses the mockups
  // send flow, so this behaves exactly like Send from the Mockups grid.
  const [sendingQuoteMockup, setSendingQuoteMockup] = useState(false);
  async function sendQuoteMockup(q: Quote) {
    if (sendingQuoteMockup) return;
    if (!q.customer_email) { toast('Add a customer email first', 'error'); return; }

    // Once the customer has ruled on a proof, the next send is a revision:
    // their old approval stops counting and the old link stops working, so
    // say that out loud and offer to tell them what changed.
    const isReapproval = q.status === 'approved' || !!q.mockup_approved_at || !!q.mockup_rejected_at;
    let message: string | undefined;
    if (isReapproval) {
      const note = prompt(
        `Send the UPDATED mockup to ${q.customer_email} for re-approval?\n\n`
        + 'Their earlier approval will be cleared and the old link will stop working.\n\n'
        + "Optional — what changed? (shown in the email, leave blank to skip)",
        '',
      );
      if (note === null) return;
      message = note.trim() || undefined;
    } else if (!confirm(`Email the mockup approval link to ${q.customer_email}?`)) {
      return;
    }

    setSendingQuoteMockup(true);
    try {
      const result = await sendQuoteMockupForApproval(q.id, message);
      setDetailQuote(result.quote);
      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
      queryClient.invalidateQueries({ queryKey: ['mockups'] });
      toast(result.is_revision
        ? `Revision ${result.quote.mockup_revision ?? ''} sent to ${q.customer_email} for re-approval`.replace('  ', ' ')
        : `Mockup approval link sent to ${q.customer_email}`);
    } catch (err) {
      toast((err as Error).message || 'Send failed', 'error');
    } finally {
      setSendingQuoteMockup(false);
    }
  }

  async function sendQuoteToArtLibrary(q: Quote) {
    const urls = quoteArtwork(q);
    if (urls.length === 0) { toast('No graphic on this quote', 'error'); return; }
    const who = q.customer_name || q.customerName || 'customer';
    let ok = 0;
    // Sequential: a burst of parallel POSTs trips the endpoint's rate limit,
    // and a half-added set is worse than a slower one.
    for (const [i, url] of urls.entries()) {
      const name = urls.length > 1
        ? `Quote #${q.id} — ${who} (${i + 1}/${urls.length})`
        : `Quote #${q.id} — ${who}`;
      try {
        const res = await fetch('/api/admin/designs-library', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
          body: JSON.stringify({ name, image_url: url, thumbnail_url: url, category: 'general', tags: ['from-quote', `quote-${q.id}`] }),
        });
        if (res.ok) ok += 1;
      } catch { /* counted below */ }
    }
    if (ok === 0) { toast('Send to Art Library failed', 'error'); return; }
    toast(ok === urls.length
      ? `Added ${ok} file${ok === 1 ? '' : 's'} to Art Library`
      : `Added ${ok} of ${urls.length} files — retry the rest`);
    queryClient.invalidateQueries({ queryKey: ['admin', 'designs-library'] });
  }

  async function downloadQuoteGraphic(q: Quote) {
    // Every graphic on the quote, not just the primary — customers upload
    // several files and the press needs all of them. Chrome prompts once
    // to allow multiple downloads, then the rest follow.
    const urls = [q.design_url, ...(q.extra_design_urls || [])]
      .filter((u): u is string => !!u)
      .filter((u, i, arr) => arr.indexOf(u) === i);
    if (urls.length === 0 && q.mockup_image_url) urls.push(q.mockup_image_url);
    if (urls.length === 0) { toast('No graphic on this quote', 'error'); return; }
    const safeName = (q.customer_name || q.customerName || 'customer').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    let failed = 0;
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i]!;
      try {
        const res = await fetch(url, { credentials: 'omit' });
        if (!res.ok) throw new Error('fetch failed');
        const blob = await res.blob();
        const ext = (blob.type.split('/')[1] || 'png').split(';')[0];
        const suffix = urls.length > 1 ? `-${i + 1}` : '';
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `quote-${q.id}-${safeName}${suffix}.${ext}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        // Give the browser a beat between saves so none get dropped.
        if (i < urls.length - 1) await new Promise((r) => setTimeout(r, 350));
      } catch {
        failed++;
        window.open(url, '_blank', 'noopener');
      }
    }
    if (urls.length > 1) {
      toast(failed ? `Downloaded ${urls.length - failed} of ${urls.length} graphics` : `Downloaded ${urls.length} graphics`, failed ? 'error' : 'success');
    }
  }

  const createBlogMutation = useMutation({
    mutationFn: (data: Partial<BlogPost>) => createBlogPost(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'blog-posts'] });
      setBlogView('list');
      resetBlogForm();
    },
  });

  const updateBlogMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<BlogPost> }) => updateBlogPost(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'blog-posts'] });
      setBlogView('list');
      resetBlogForm();
    },
  });

  const deleteBlogMutation = useMutation({
    mutationFn: deleteBlogPost,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'blog-posts'] });
    },
  });

  const publishBlogMutation = useMutation({
    mutationFn: publishBlogPost,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'blog-posts'] });
    },
  });

  const createInvoiceMutation = useMutation({
    mutationFn: (data: CreateInvoiceData) => createInvoice(data),
    onSuccess: (inv) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'invoices'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
      const order = orderNumber(inv?.quote_id);
      toast(`${inv?.invoice_number || 'Invoice'} saved${order ? ` · Order ${order}` : ''}`);
      setInvoiceView('list');
      resetInvoiceForm();
    },
    onError: (err) => alert(`Failed to create invoice: ${err instanceof Error ? err.message : 'Unknown error'}`),
  });

  const updateInvoiceMutation = useMutation({
    mutationFn: (data: CreateInvoiceData & { id: string }) => {
      const { id, ...rest } = data;
      return updateInvoice(id, rest);
    },
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'invoices'] });
      // Stay in the editor — bouncing back to the list on every save made
      // iterative edits painful. Refresh the stored copy so the Payments
      // card reflects what was just saved.
      setEditingInvoiceFull(updated);
      toast('Invoice updated');
    },
    onError: (err) => toast(`Failed to update: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error'),
  });

  const sendInvoiceMutation = useMutation({
    mutationFn: (id: string) => sendInvoice(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'invoices'] });
      toast('Invoice sent');
    },
    onError: (err) => toast(`Failed to send: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error'),
  });

  // Texting doesn't change the invoice's status the way emailing it does —
  // it's a nudge to an invoice the customer already has, so there is nothing
  // to invalidate.
  // `variables` is the id currently in flight, so each row can show its own
  // pending state instead of every Text button reading "Texting…" at once.
  const textInvoiceMutation = useMutation({
    mutationFn: (id: string) => sendInvoiceSms(id),
    onSuccess: () => toast('Invoice texted'),
    onError: (err) => toast(`Failed to text: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error'),
  });

  const deleteInvoiceMutation = useMutation({
    mutationFn: deleteInvoice,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'invoices'] }),
  });

  // Close out: the invoice leaves the list and the order pipeline but keeps
  // its history. This is the "done with this" action that was missing — the
  // only exits used to be Delete (destructive) or leaving it to sit forever.
  const archiveInvoiceMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => archiveInvoice(id, reason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'invoices'] });
      if (invoiceView !== 'list') { setInvoiceView('list'); resetInvoiceForm(); }
      toast('Invoice closed and archived');
    },
    onError: (err) => toast(`Failed to archive: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error'),
  });

  // Quick Bill — a one-screen bill for a customer at the counter or on the
  // phone, with no quote behind it: who, how much, send it / text it / they
  // already paid. The full invoice editor stays for everything else.
  const [quickBillOpen, setQuickBillOpen] = useState(false);

  const recordPaymentMutation = useMutation({
    mutationFn: ({ id, amount, method, overpay_ok }: { id: string; amount: number; method: string; overpay_ok?: boolean }) => recordPayment(id, { amount, method, overpay_ok }),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'invoices'] });
      // Keep the Edit-screen Payments block in sync after a recorded payment
      // — invoicesQuery refetches, but if the list filter excludes this row
      // we'd otherwise be stuck on stale numbers.
      if (updated && String(updated.id) === editingInvoiceId) {
        setEditingInvoiceFull(updated);
      }
      setRecordPaymentInvoice(null);
      setPaymentAmount('');
      setPaymentMethod('cash');
      setAllowOverpay(false);
      toast(updated && Number(updated.amount_due) <= 0 ? `${updated.invoice_number} paid in full` : 'Payment recorded');
    },
    onError: (err) => toast(`Failed: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error'),
  });

  const sendPriceMutation = useMutation({
    mutationFn: (data: SendQuotePricePayload) => sendQuotePrice(data),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'orders'] });
      setPriceModalQuote(null);
      setPriceBase('');
      setPricePrinting('');
      setPriceDesignFee('0');
      setPriceRushFee('0');
      setPriceMessage('');
      if (result?.emailError) {
        // The price is saved and the accept link is live; only the email
        // failed. Say exactly that, so the admin texts the link instead of
        // re-sending (which used to re-mint the token) or re-typing the price.
        toast(`Price saved — the email did not go out (${result.emailError}). Text the customer the quote link instead.`, 'error');
      } else {
        toast('Price sent to customer');
      }
    },
    onError: (err) => {
      toast(`Failed to send quote: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error');
    },
  });

  function resetInvoiceForm() {
    setInvoiceForm({
      customer_name: '', customer_email: '', customer_phone: '', cc_emails: '', customer_address: '',
      items: [{ description: '', quantity: 1, unit_price: 0, weight_oz: 0, shipping_cost: 0 }],
      tax: '0', shipping: '0', discount: '0', notes: '', due_date: '',
      mockup_id: null, mockup_preview_url: null, mockup_preview_url_back: null, extra_mockups: [],
    });
    setPreviewInvoice(null);
    setInvoiceProductSearch('');
    setEditingInvoiceId(null);
    setEditingInvoiceFull(null);
    setInvoiceQuoteId(null);
    setMockupAttachToInvoice(false);
    // Don't inherit the rate recovered from whichever invoice was open last.
    setInvoiceTaxRate(DEFAULT_INVOICE_TAX_RATE);
  }

  function calcInvoiceSubtotal() {
    return invoiceForm.items.reduce((sum, it) => sum + (it.quantity * it.unit_price) + ((it.shipping_cost || 0) * it.quantity), 0);
  }

  const totalWeight = invoiceForm.items.reduce((sum, it) => sum + ((it.weight_oz || 0) * it.quantity), 0);

  // Auto-compute the tax dollar amount from the tax rate whenever items or
  // the rate change. Admin can still manually override the $ field, but
  // changing the rate or editing an item recomputes it.
  useEffect(() => {
    const rate = parseFloat(invoiceTaxRate);
    if (!Number.isFinite(rate)) return;
    const sub = invoiceForm.items.reduce((s, it) => s + (it.quantity * it.unit_price) + ((it.shipping_cost || 0) * it.quantity), 0);
    const newTax = +(sub * (rate / 100)).toFixed(2);
    setInvoiceForm((p) => (p.tax === String(newTax) ? p : { ...p, tax: String(newTax) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceTaxRate, JSON.stringify(invoiceForm.items)]);

  function calcInvoiceTotal() {
    const sub = calcInvoiceSubtotal();
    return sub + (parseFloat(invoiceForm.tax) || 0) + (parseFloat(invoiceForm.shipping) || 0) - (parseFloat(invoiceForm.discount) || 0);
  }

  function handleInvoiceItemChange(idx: number, field: keyof InvoiceItem, value: string | number) {
    if (field === 'size' || field === 'color') invRepriceRef.current.add(idx);
    setInvoiceForm(prev => {
      const items = [...prev.items];
      const existing = items[idx] ?? { description: '', quantity: 1, unit_price: 0 };
      items[idx] = { ...existing, [field]: field === 'description' ? String(value) : Number(value) };
      return { ...prev, items };
    });
  }

  function addInvoiceItem(desc = '', qty = 1, price = 0, weightOz = 0, shipCost = 0) {
    setInvoiceForm(prev => ({
      ...prev,
      items: [...prev.items, { description: desc, quantity: qty, unit_price: price, weight_oz: weightOz, shipping_cost: shipCost }],
    }));
  }

  // Add a non-apparel charge line — the same presets as a quote's "Add fee".
  // Qty seeds to 1: most fees are flat, and a zero-qty line prices at $0,
  // which looks like a bug when it's really an unfilled field.
  const [invoiceFeeMenuOpen, setInvoiceFeeMenuOpen] = useState(false);
  function addInvoiceFee(name: string) {
    setInvoiceForm(prev => ({
      ...prev,
      items: [...prev.items, { description: name, quantity: 1, unit_price: 0, item_type: 'fee' }],
    }));
    setInvoiceFeeMenuOpen(false);
  }

  function removeInvoiceItem(idx: number) {
    setInvoiceForm(prev => ({
      ...prev,
      items: prev.items.filter((_, i) => i !== idx),
    }));
  }

  // Shared by the "Add Products from Catalog" box and the per-line
  // Description autocomplete: opens the size/color configurator for an S&S
  // product. replaceIdx, when set, is the line the configured rows replace.
  async function openProductConfigurator(p: Product, replaceIdx: number | null = null) {
    const wholesale = p.base_price && Number(p.base_price) > 0 ? Number(p.base_price) : null;
    const customP = p.custom_price ? Number(p.custom_price) : null;
    const ssId = (p as unknown as Record<string, unknown>).ss_id;
    let weightOz = 0;
    if (ssId) {
      try {
        const wr = await fetch(`/api/products/weight/${ssId}`);
        if (wr.ok) { const wd = await wr.json(); weightOz = wd.weight_oz || 0; }
      } catch {}
    }
    // Sizes/colors come from the S&S catalog row (colors may be {name,hex}
    // objects); if the row has no size run yet, pull it live from S&S
    // (which also heals the products row).
    const nameOf = (v: unknown) =>
      v && typeof v === 'object' && 'name' in v ? String((v as { name: unknown }).name) : String(v ?? '');
    const rawSizes = (p as unknown as { sizes?: unknown }).sizes;
    let sizes = Array.isArray(rawSizes) ? rawSizes.map(nameOf).filter(Boolean) : [];
    let colorNames = Array.isArray(p.colors) ? p.colors.map(nameOf).filter(Boolean) : [];
    if ((sizes.length === 0 || colorNames.length === 0) && ssId) {
      try {
        const d = await fetchSsStyleDetail(String(ssId));
        if (sizes.length === 0) sizes = (d.sizes ?? []).map(nameOf).filter(Boolean);
        if (colorNames.length === 0) colorNames = (d.colors ?? []).map(nameOf).filter(Boolean);
      } catch { /* fall back to the standard grid */ }
    }
    setProductConfig({
      product: p,
      unitPrice: customP || wholesale || 0,
      weightOz,
      color: colorNames[0] ?? '',
      sizeQtys: {},
      sizes,
      colorNames,
      replaceIdx,
      sizeCosts: null,
    });
    loadConfiguratorSizeCosts(p, colorNames[0] ?? '');
  }

  // Live per-size S&S pricing for the configurator (extended sizes cost
  // more; white vs colors can differ too). Best effort — the flat
  // unitPrice remains the fallback for sizes S&S doesn't return.
  async function loadConfiguratorSizeCosts(p: Product, color: string) {
    const rec = p as unknown as Record<string, unknown>;
    const styleQ = String(rec.style_number || p.name || '').trim();
    if (styleQ.length < 2) return;
    try {
      const res = await fetch(
        `/api/quotes/admin/live-cost?styleQ=${encodeURIComponent(styleQ)}&color=${encodeURIComponent(color.trim())}`,
        { headers: { Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` } },
      );
      if (!res.ok) return;
      const d = await res.json();
      const costs: Record<string, number> = {};
      for (const [k, v] of Object.entries((d.sizes ?? {}) as Record<string, { cost: number }>)) {
        const c = Number(v.cost);
        if (Number.isFinite(c) && c > 0) costs[k] = c;
      }
      if (Object.keys(costs).length === 0) return;
      setProductConfig((cur) => (cur && cur.product.id === p.id ? { ...cur, sizeCosts: costs } : cur));
    } catch { /* keep flat price */ }
  }

  // Wholesale blank cost for one size line (live S&S, falls back to the
  // style-level price when the size isn't in the live rows).
  function configCostForSize(cfg: NonNullable<typeof productConfig>, sz: string): number {
    if (!cfg.sizeCosts) return cfg.unitPrice;
    const norm = (x: string) => x.toUpperCase().replace(/^([0-9])X$/, '$1XL').trim();
    for (const [k, v] of Object.entries(cfg.sizeCosts)) {
      if (norm(k) === norm(sz)) return +v.toFixed(2);
    }
    return cfg.unitPrice;
  }

  // Sell price for one size line: the product's custom_price (house sell
  // price) plus the real extended-size upcharge when set; otherwise the
  // standard markup over wholesale.
  function configSellForSize(cfg: NonNullable<typeof productConfig>, sz: string): number {
    const cost = configCostForSize(cfg, sz);
    const customP = cfg.product.custom_price ? Number(cfg.product.custom_price) : null;
    if (customP && cfg.sizeCosts) {
      const base = Math.min(...Object.values(cfg.sizeCosts));
      return +(customP + Math.max(0, cost - base)).toFixed(2);
    }
    if (customP) return customP;
    return +(cost * STANDARD_MARKUP).toFixed(2);
  }

  // Launches Design Studio in attach-to-invoice mode. If the invoice hasn't
  // been saved yet, save it as a draft first so we have an id for the
  // studio to write back to. The studio handles render + composite + mockup
  // creation, then navigates back to /admin?section=invoices&editInvoice=<id>.
  async function handleOpenStudioForInvoice(asExtra = false) {
    if (openingStudio) return;
    if (!invoiceForm.customer_name || !invoiceForm.customer_email) {
      alert('Add a customer name and email before designing a mockup.');
      return;
    }
    setOpeningStudio(true);
    try {
      let invoiceId = editingInvoiceId;
      if (!invoiceId) {
        const subtotal = calcInvoiceSubtotal();
        const total = calcInvoiceTotal();
        const draft = await createInvoiceMutation.mutateAsync({
          customer_name: invoiceForm.customer_name,
          customer_email: invoiceForm.customer_email.replace(/^mailto:/i, '').trim(),
          customer_phone: invoiceForm.customer_phone || undefined,
          cc_emails: invoiceForm.cc_emails.split(',').map((e) => e.trim()).filter(Boolean),
          customer_address: invoiceForm.customer_address || undefined,
          items: invoiceForm.items,
          subtotal,
          tax: parseFloat(invoiceForm.tax) || 0,
          shipping: parseFloat(invoiceForm.shipping) || 0,
          discount: parseFloat(invoiceForm.discount) || 0,
          total,
          notes: invoiceForm.notes || undefined,
          due_date: invoiceForm.due_date || undefined,
          deposit_percent: invoiceRequireDeposit ? (parseInt(invoiceDepositPercent, 10) || 50) : 0,
        });
        invoiceId = String(draft.id);
      }
      // If the invoice already has a mockup attached, edit it in place
      // instead of spawning a fresh row. Studio detects editMockup and
      // PATCHes the existing record.
      // asExtra: always create a FRESH mockup and have the server append it
      // to extra_mockups instead of replacing the primary.
      const editParam = !asExtra && invoiceForm.mockup_id ? `&editMockup=${invoiceForm.mockup_id}` : '';
      const extraParam = asExtra ? '&extraMockup=1' : '';
      navigate(`/design?attachToInvoice=${encodeURIComponent(invoiceId)}${editParam}${extraParam}`);
    } catch (e) {
      alert(`Failed to open studio: ${e instanceof Error ? e.message : 'unknown'}`);
    } finally {
      setOpeningStudio(false);
    }
  }

  // Open the invoice editor pre-loaded with a row's data. Used by the Edit
  // button and by clicking anywhere on a list row.
  function openInvoiceEditor(inv: Invoice) {
    setEditingInvoiceId(inv.id);
    setEditingInvoiceFull(inv);
    setInvoiceQuoteId(inv.quote_id != null ? Number(inv.quote_id) : null);
    // Recover the rate this invoice was actually taxed at, so merely opening
    // it (and saving/re-sending) doesn't rewrite its tax at the default rate.
    // Derived from the item subtotal rather than inv.subtotal because that's
    // what the auto-recompute effect multiplies.
    const itemSubtotal = (Array.isArray(inv.items) ? inv.items : []).reduce(
      (sum, it) => sum + ((it.quantity || 0) * (it.unit_price || 0)) + ((it.shipping_cost || 0) * (it.quantity || 0)),
      0,
    );
    const storedTax = Number(inv.tax) || 0;
    // Blank rate when there's nothing to divide by: the effect bails on a
    // non-finite rate, which leaves the stored tax exactly as it was.
    setInvoiceTaxRate(itemSubtotal > 0 ? String(+((storedTax / itemSubtotal) * 100).toFixed(4)) : '');
    setInvoiceForm({
      customer_name: inv.customer_name || '',
      customer_email: inv.customer_email || '',
      customer_phone: inv.customer_phone || '',
      cc_emails: (inv.cc_emails || []).join(', '),
      customer_address: '',
      items: Array.isArray(inv.items) ? inv.items : [{ description: '', quantity: 1, unit_price: 0 }],
      tax: String(inv.tax || 0),
      shipping: String(inv.shipping || 0),
      discount: String(inv.discount || 0),
      notes: inv.notes || '',
      due_date: dateInputValue(inv.due_date),
      mockup_id: inv.mockup_id ?? null,
      mockup_preview_url: inv.mockup_preview_url ?? null,
      mockup_preview_url_back: inv.mockup_preview_url_back ?? null, extra_mockups: (inv.extra_mockups ?? []),
    });
    setInvoiceView('create');
  }

  function handleSaveInvoiceDraft() {
    const subtotal = calcInvoiceSubtotal();
    const total = calcInvoiceTotal();
    const data: CreateInvoiceData = {
      customer_name: invoiceForm.customer_name,
      customer_email: invoiceForm.customer_email.replace(/^mailto:/i, '').trim(),
      customer_phone: invoiceForm.customer_phone || undefined,
      cc_emails: invoiceForm.cc_emails.split(',').map((e) => e.trim()).filter(Boolean),
      customer_address: invoiceForm.customer_address || undefined,
      items: invoiceForm.items,
      subtotal,
      tax: parseFloat(invoiceForm.tax) || 0,
      shipping: parseFloat(invoiceForm.shipping) || 0,
      discount: parseFloat(invoiceForm.discount) || 0,
      total,
      notes: invoiceForm.notes || undefined,
      due_date: invoiceForm.due_date || undefined,
      deposit_percent: invoiceRequireDeposit ? (parseInt(invoiceDepositPercent, 10) || 50) : 0,
      mockup_id: invoiceForm.mockup_id,
      extra_mockups: invoiceForm.extra_mockups,
      quote_id: invoiceQuoteId != null ? String(invoiceQuoteId) : (editingInvoiceId ? null : undefined),
    };
    if (editingInvoiceId) {
      updateInvoiceMutation.mutate({ id: editingInvoiceId, ...data });
    } else {
      createInvoiceMutation.mutate(data);
    }
  }

  function handlePreviewInvoice() {
    const subtotal = calcInvoiceSubtotal();
    const total = calcInvoiceTotal();
    const data: CreateInvoiceData = {
      customer_name: invoiceForm.customer_name,
      customer_email: invoiceForm.customer_email.replace(/^mailto:/i, '').trim(),
      customer_phone: invoiceForm.customer_phone || undefined,
      cc_emails: invoiceForm.cc_emails.split(',').map((e) => e.trim()).filter(Boolean),
      customer_address: invoiceForm.customer_address || undefined,
      items: invoiceForm.items,
      subtotal,
      tax: parseFloat(invoiceForm.tax) || 0,
      shipping: parseFloat(invoiceForm.shipping) || 0,
      discount: parseFloat(invoiceForm.discount) || 0,
      total,
      notes: invoiceForm.notes || undefined,
      due_date: invoiceForm.due_date || undefined,
      deposit_percent: invoiceRequireDeposit ? (parseInt(invoiceDepositPercent, 10) || 50) : 0,
      mockup_id: invoiceForm.mockup_id,
      extra_mockups: invoiceForm.extra_mockups,
      quote_id: invoiceQuoteId != null ? String(invoiceQuoteId) : (editingInvoiceId ? null : undefined),
    };
    setPreviewInvoice(data);
    setInvoiceView('preview');
  }

  async function handleSendPreviewedInvoice() {
    if (!previewInvoice) return;
    try {
      // Editing an existing invoice must UPDATE it, never mint a duplicate
      // with the next number — that's the Danny Hudson double-invoice bug.
      // updateInvoice is called directly (not via updateInvoiceMutation) so
      // its onSuccess alert/view-reset doesn't fire mid-send.
      const created = editingInvoiceId
        ? await updateInvoice(editingInvoiceId, previewInvoice)
        : await createInvoiceMutation.mutateAsync(previewInvoice);
      if (created?.id) {
        await sendInvoiceMutation.mutateAsync(String(created.id));
      }
      setPreviewInvoice(null);
      setEditingInvoiceId(null);
      // Leave the now-empty preview view, or the screen renders blank
      // (invoiceView === 'preview' with previewInvoice === null shows nothing).
      setInvoiceView('list');
      resetInvoiceForm();
      queryClient.invalidateQueries({ queryKey: ['admin', 'invoices'] });
    } catch (err) {
      if (editingInvoiceId) alert(`Failed to update/send: ${err instanceof Error ? err.message : 'Unknown error'}`);
      // create-path errors are already alerted by the mutation's onError
    }
  }

  // Customer has already paid (cash, Zelle, etc.) — create the invoice,
  // record a full payment for it, then send. The server-side /:id/send route
  // will see amount_due === 0 and email a receipt instead of a payment link.
  async function handleSaveAndMarkPaid() {
    if (!previewInvoice) return;
    // Method comes from the select beside the button (paymentMethod state),
    // not a browser prompt — prompts are blocked inside the iOS wrapper and
    // read as a bug on a phone at the counter.
    const method = paymentMethod || 'cash';
    try {
      // Same duplicate guard as handleSendPreviewedInvoice: update in place
      // when editing an existing invoice.
      const created = editingInvoiceId
        ? await updateInvoice(editingInvoiceId, previewInvoice)
        : await createInvoiceMutation.mutateAsync(previewInvoice);
      if (created?.id) {
        await recordPaymentMutation.mutateAsync({
          id: String(created.id),
          amount: Number(previewInvoice.total),
          // Lower-cased so it matches the stored values the rest of the admin
          // labels off — one older row went in as 'Card'.
          method: method.trim().toLowerCase() || 'cash',
        });
        await sendInvoiceMutation.mutateAsync(String(created.id));
      }
      setPreviewInvoice(null);
      setEditingInvoiceId(null);
      setInvoiceView('list');
      resetInvoiceForm();
      queryClient.invalidateQueries({ queryKey: ['admin', 'invoices'] });
    } catch (err) {
      if (editingInvoiceId) alert(`Failed to update/send: ${err instanceof Error ? err.message : 'Unknown error'}`);
      // create-path errors are already alerted by the mutation's onError
    }
  }

  function fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function handleCreateEmbroideryJob() {
    if (!embroideryForm.name || !embroideryForm.file) return;
    setEmbroideryBusy(true);
    try {
      const imageBase64 = await fileToBase64(embroideryForm.file);
      await createEmbroideryJob({
        name: embroideryForm.name,
        notes: embroideryForm.notes || undefined,
        imageBase64,
        filename: embroideryForm.file.name,
        colors: embroideryForm.colors ? parseInt(embroideryForm.colors, 10) : null,
      });
      setEmbroideryUploadOpen(false);
      setEmbroideryForm({ name: '', notes: '', file: null, colors: '' });
      queryClient.invalidateQueries({ queryKey: ['embroidery-jobs'] });
    } catch (err: any) {
      alert(`Upload failed: ${err?.message || err}`);
    } finally {
      setEmbroideryBusy(false);
    }
  }

  async function handleAttachDst(id: number, file: File) {
    setEmbroideryBusy(true);
    try {
      const dstBase64 = await fileToBase64(file);
      await attachEmbroideryDst(id, dstBase64, file.name);
      queryClient.invalidateQueries({ queryKey: ['embroidery-jobs'] });
    } catch (err: any) {
      alert(`DST upload failed: ${err?.message || err}`);
    } finally {
      setEmbroideryBusy(false);
      setDstUploadForId(null);
    }
  }

  async function handleChangeEmbroideryStatus(id: number, status: EmbroideryJob['status']) {
    try {
      await updateEmbroideryJob(id, { status });
      queryClient.invalidateQueries({ queryKey: ['embroidery-jobs'] });
    } catch (err: any) {
      alert(err?.message || 'Update failed');
    }
  }

  async function handleVectorize(id: number) {
    setEmbroideryBusy(true);
    try {
      await vectorizeEmbroideryJob(id, 1);
      queryClient.invalidateQueries({ queryKey: ['embroidery-jobs'] });
    } catch (err: any) {
      alert(`Vectorize failed: ${err?.message || err}`);
    } finally {
      setEmbroideryBusy(false);
    }
  }

  async function handleSaveMockup() {
    if (!mockupForm.product_id && !editingMockup?.product_id) {
      alert('Please pick a product');
      return;
    }
    setMockupBusy(true);
    try {
      let graphicUrl = mockupForm.graphic_url;
      if (mockupForm.graphicFile) {
        const dataUrl = await fileToBase64(mockupForm.graphicFile);
        const uploadRes = await fetch('/api/quotes/upload-design', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
          body: JSON.stringify({ imageBase64: dataUrl, filename: mockupForm.graphicFile.name, customerEmail: mockupForm.customer_email || 'admin-mockup' }),
        });
        if (uploadRes.ok) {
          const d = await uploadRes.json();
          graphicUrl = d.url || dataUrl;
        } else {
          graphicUrl = dataUrl;
        }
      }

      const payload: Partial<Mockup> = {
        // No more Name field in the modal — it was a duplicate of Customer.
        // Auto-derive: customer name (if known) + product, falling back to
        // a date stamp so every row still has a unique-ish label.
        name: (mockupForm.customer_name && mockupForm.customer_name.trim())
          || (mockupForm.customer_email && mockupForm.customer_email.trim())
          || `Mockup ${new Date().toISOString().slice(0, 10)}`,
        customer_id: mockupForm.customer_id ? Number(mockupForm.customer_id) : null,
        customer_email: mockupForm.customer_email || null,
        customer_name: mockupForm.customer_name || null,
        product_id: mockupForm.product_id ? Number(mockupForm.product_id) : null,
        graphic_url: graphicUrl || null,
        placement: mockupForm.placement,
        notes: mockupForm.notes || null,
      };
      let savedMockup: Mockup | null = null;
      if (editingMockup) {
        savedMockup = await updateMockup(editingMockup.id, payload);
      } else {
        savedMockup = await createMockup(payload);
      }
      // If the modal was opened from the Create Invoice screen, write the
      // resulting id + preview URL into invoiceForm so the invoice carries
      // the linkage when saved.
      if (mockupAttachToInvoice && savedMockup) {
        setInvoiceForm((p) => ({
          ...p,
          mockup_id: savedMockup!.id,
          mockup_preview_url: savedMockup!.preview_image_url || p.mockup_preview_url,
        }));
        setMockupAttachToInvoice(false);
      }
      setMockupModalOpen(false);
      setEditingMockup(null);
      setMockupForm({ name: '', customer_id: '', customer_email: '', customer_name: '', product_id: '', graphic_url: '', graphicFile: null, notes: '', placement: { x: 35, y: 30, width: 30 } });
      queryClient.invalidateQueries({ queryKey: ['mockups'] });
    } catch (err: any) {
      alert(err?.message || 'Save failed');
    } finally {
      setMockupBusy(false);
    }
  }

  async function handleConvertMockup(id: number) {
    const qtyStr = prompt('Quantity for the quote?', '10');
    const qty = parseInt(qtyStr || '10', 10) || 10;
    try {
      const result = await convertMockupToQuote(id, { quantity: qty });
      alert(`Quote #${result.quote.id} created. Find it in the Quotes section.`);
      queryClient.invalidateQueries({ queryKey: ['mockups'] });
    } catch (err: any) {
      alert(err?.message || 'Convert failed');
    }
  }

  // Email the mockup's own customer_email an approval link. Same server call
  // the quote modal's send-mockup uses, so a mockup approved from here lands
  // in exactly the same state as one approved through the order process:
  // status 'sent' → customer taps approve/reject on /mockup/<token> → status
  // 'approved' and, if the mockup is tied to a quote, that quote advances too.
  // Re-sending after an approve/reject automatically bumps the revision and
  // issues a fresh token, invalidating the old email's link.
  const [sendingMockupId, setSendingMockupId] = useState<number | null>(null);
  async function handleSendMockupApproval(m: Mockup) {
    if (!m.customer_email) {
      toast('Add a customer email in Details first — that is who the approval goes to', 'error');
      setDetailsMockupTarget(m);
      return;
    }
    const verb = ['approved', 'rejected'].includes(m.status) ? 'Send a revision of' : 'Send';
    if (!confirm(`${verb} "${m.name || 'this mockup'}" to ${m.customer_email} for approval?`)) return;
    const message = prompt('Optional note to include in the email (leave blank for none):', '') ?? '';
    setSendingMockupId(m.id);
    try {
      const r = await fetch(`/api/admin/mockups/${m.id}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
        body: JSON.stringify({ message: message.trim() || undefined }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
      setMockupAfterSend(body.approve_url || null);
      toast(body.is_revision
        ? `Revision ${body.revision ?? ''} sent to ${m.customer_email} — the old link no longer works`
        : `Approval request sent to ${m.customer_email}`);
      await mockupsQuery.refetch();
    } catch (err: any) {
      toast(err?.message || 'Send failed', 'error');
    } finally {
      setSendingMockupId(null);
    }
  }

  async function handleDeleteMockup(id: number) {
    if (!confirm('Delete this mockup?')) return;
    try {
      await deleteMockup(id);
      queryClient.invalidateQueries({ queryKey: ['mockups'] });
    } catch (err: any) {
      alert(err?.message || 'Delete failed');
    }
  }

  async function handleRegenerateMockupPreview(id: number) {
    try {
      await regenerateMockupPreview(id);
      queryClient.invalidateQueries({ queryKey: ['mockups'] });
    } catch (err: any) {
      alert(err?.message || 'Re-render failed');
    }
  }

  const [backfilling, setBackfilling] = useState(false);
  async function handleBackfillMockupPreviews() {
    if (backfilling) return;
    if (!confirm('Re-render previews for every mockup that doesn\'t have one? This can take a few seconds per row.')) return;
    setBackfilling(true);
    try {
      const result = await backfillMockupPreviews();
      alert(`Done. ${result.succeeded} re-rendered, ${result.failed} failed (of ${result.candidates} candidates).`);
      queryClient.invalidateQueries({ queryKey: ['mockups'] });
    } catch (err: any) {
      alert(err?.message || 'Backfill failed');
    } finally {
      setBackfilling(false);
    }
  }

  async function handleDeleteEmbroideryJob(id: number) {
    if (!confirm('Delete this embroidery job? The uploaded files will stay on Spaces.')) return;
    try {
      await deleteEmbroideryJob(id);
      queryClient.invalidateQueries({ queryKey: ['embroidery-jobs'] });
    } catch (err: any) {
      alert(err?.message || 'Delete failed');
    }
  }

  function parseCustomerCsv(text: string): { name: string; email: string; phone?: string }[] {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return [];
    // Detect header
    const first = lines[0]!.toLowerCase();
    const hasHeader = /(^|,)\s*(name|first\s*name)/.test(first) || /(^|,)\s*email/.test(first);
    const dataLines = hasHeader ? lines.slice(1) : lines;

    // Column index map (default: name, email, phone)
    let nameIdx = 0;
    let emailIdx = 1;
    let phoneIdx: number | null = 2;
    if (hasHeader) {
      const cols = lines[0]!.split(',').map((c) => c.trim().toLowerCase().replace(/^['"]|['"]$/g, ''));
      const n = cols.findIndex((c) => c === 'name' || c === 'full name' || c === 'customer' || c === 'customer name');
      const e = cols.findIndex((c) => c === 'email' || c === 'email address' || c === 'e-mail');
      const p = cols.findIndex((c) => c === 'phone' || c === 'phone number' || c === 'mobile' || c === 'cell');
      if (n >= 0) nameIdx = n;
      if (e >= 0) emailIdx = e;
      phoneIdx = p >= 0 ? p : null;
    }

    // Minimal CSV parser that handles quoted fields with commas
    function splitCsvLine(line: string): string[] {
      const out: string[] = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
          if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
          else if (ch === '"') { inQuotes = false; }
          else { cur += ch; }
        } else {
          if (ch === ',') { out.push(cur); cur = ''; }
          else if (ch === '"' && cur === '') { inQuotes = true; }
          else { cur += ch; }
        }
      }
      out.push(cur);
      return out.map((s) => s.trim());
    }

    return dataLines.map((line) => {
      const cells = splitCsvLine(line);
      return {
        name: cells[nameIdx] || '',
        email: cells[emailIdx] || '',
        phone: phoneIdx !== null ? (cells[phoneIdx] || undefined) : undefined,
      };
    }).filter((r) => r.name && r.email);
  }

  async function handleCsvFile(file: File) {
    setCsvError(null);
    setCsvResult(null);
    try {
      const text = await file.text();
      const rows = parseCustomerCsv(text);
      if (rows.length === 0) {
        setCsvError('No valid rows found. CSV needs columns: name, email (and optional phone).');
        setCsvRows([]);
        return;
      }
      setCsvRows(rows);
    } catch (err: any) {
      setCsvError(err?.message || 'Failed to read CSV');
    }
  }

  async function handleBulkImport() {
    if (csvRows.length === 0) return;
    setCsvImporting(true);
    setCsvError(null);
    try {
      const result = await bulkImportCustomers(csvRows, csvUpdateExisting);
      setCsvResult(result);
      // Refresh the customer list
      queryClient.invalidateQueries({ queryKey: ['customers'] });
    } catch (err: any) {
      setCsvError(err?.message || 'Import failed');
    } finally {
      setCsvImporting(false);
    }
  }

  // Aggregate per-size quantities across all line items. Falls back to the
  // legacy `quote.sizes` column when no items are present (instant-quote etc).
  // Items that carry a quantity but no size breakdown contribute under a
  // synthetic "—" key so the Send Price grid still renders a row to price.
  const NO_SIZE_KEY = '—';
  // Fee lines are charges, not garments. They carry no sizes and a quantity
  // that counts units of the charge (6 shirts to print, 1 digitizing setup),
  // so anything that reasons about the size run has to skip them — otherwise
  // a $180 "print customer garments" line lands in the size map as 6 phantom
  // garments priced at the garment markup, and its real $180 never arrives.
  const isFeeItem = (it: { item_type?: string | null }) => it?.item_type === 'fee';

  // What a fee line actually bills: the admin's override line_total when set,
  // otherwise amount-each × qty. Mirrors the server's SUM(line_total).
  function feeLinesForQuote(q: Quote | null): Array<{ name: string; amount: number }> {
    if (!q?.items) return [];
    return q.items.filter(isFeeItem).map((it) => {
      const lineTotal = it.line_total != null && it.line_total !== '' ? Number(it.line_total) : NaN;
      const amount = Number.isFinite(lineTotal)
        ? lineTotal
        : (Number(it.unit_price) || 0) * (Number(it.quantity) || 0);
      return { name: String(it.product_name || 'Fee'), amount: Number.isFinite(amount) ? amount : 0 };
    });
  }

  function sizeMapForQuote(q: Quote | null): Record<string, number> {
    const out: Record<string, number> = {};
    if (!q) return out;
    const garments = q.items?.filter((it) => !isFeeItem(it)) ?? [];
    if (garments.length > 0) {
      for (const it of garments) {
        const sizes = Array.isArray(it.sizes) ? (it.sizes as Array<{ size: string; quantity: number }>) : [];
        const itemQty = Number(it.quantity) || 0;
        if (sizes.length > 0) {
          for (const s of sizes) {
            if (s?.size && Number(s.quantity) > 0) out[s.size] = (out[s.size] || 0) + Number(s.quantity);
          }
        } else if (itemQty > 0) {
          out[NO_SIZE_KEY] = (out[NO_SIZE_KEY] || 0) + itemQty;
        }
      }
      return out;
    }
    // Line items exist but every one of them is a fee — a charge-only quote
    // (printing on garments the customer brought, a digitizing setup). There
    // is no size run to price, and falling through to the legacy columns
    // would invent one out of q.quantity.
    if ((q.items?.length ?? 0) > 0) return out;
    const legacy = typeof q.sizes === 'string' ? JSON.parse(q.sizes as string) : q.sizes;
    if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
      for (const [size, qty] of Object.entries(legacy as Record<string, number>)) {
        if (Number(qty) > 0) out[size] = Number(qty);
      }
    } else if (Array.isArray(legacy)) {
      for (const s of legacy as Array<{ size: string; quantity: number }>) {
        if (s?.size && Number(s.quantity) > 0) out[s.size] = (out[s.size] || 0) + Number(s.quantity);
      }
    }
    // Final fallback: quote has just a plain quantity (legacy instant-quote
    // pre-sizes, or a customer who didn't break out per-size). Show one
    // row keyed by NO_SIZE_KEY so the admin still has a price input.
    if (Object.keys(out).length === 0 && Number(q.quantity) > 0) {
      out[NO_SIZE_KEY] = Number(q.quantity);
    }
    return out;
  }

  // Per-size opening markups: items' unit_price flows into the matching
  // size cells so admins start from whatever the customer was already
  // shown (e.g. the instant-quote calculator result). When line items
  // don't carry a unit_price (older quotes, hand-typed submissions),
  // fall back to `estimated_price / total_quantity` so the modal opens
  // with the customer's actual quoted price instead of $0.
  function initialMarkups(q: Quote | null): Record<string, string> {
    const seeded: Record<string, string> = {};
    const sizeMap = sizeMapForQuote(q);
    for (const size of Object.keys(sizeMap)) seeded[size] = '';
    if (q?.items) {
      for (const it of q.items) {
        if (isFeeItem(it)) continue; // a fee's amount-each is not a garment price
        const unit = it.unit_price != null && it.unit_price !== '' ? String(it.unit_price) : '';
        if (!unit) continue;
        const sizes = Array.isArray(it.sizes) ? (it.sizes as Array<{ size: string; quantity: number }>) : [];
        if (sizes.length > 0) {
          for (const s of sizes) if (s?.size && Number(s.quantity) > 0 && !seeded[s.size]) seeded[s.size] = unit;
        } else if (Number(it.quantity) > 0 && !seeded[NO_SIZE_KEY]) {
          seeded[NO_SIZE_KEY] = unit;
        }
      }
    }
    // Fallback: if nothing got seeded but the quote already has an
    // estimated_price, spread the per-unit average across every empty cell.
    const totalQty = Object.values(sizeMap).reduce((a, b) => a + Number(b), 0);
    const est = Number(q?.estimated_price ?? 0);
    if (est > 0 && totalQty > 0) {
      const perUnit = (est / totalQty).toFixed(2);
      for (const key of Object.keys(seeded)) {
        if (!seeded[key]) seeded[key] = perUnit;
      }
    }
    return seeded;
  }

  async function handleCalculateFromGangSheet() {
    if (!priceModalQuote) return;
    setCalcError(null);
    setCalcLoading(true);
    try {
      // Prefer the first line item's product_id; legacy column otherwise.
      const firstItem = priceModalQuote.items?.[0];
      const productId = firstItem?.product_id
        ?? Number((priceModalQuote as unknown as { product_id?: number }).product_id || 0);
      const totalQty = Object.values(sizeMapForQuote(priceModalQuote)).reduce((a, b) => a + b, 0);
      const qty = totalQty || Number(priceModalQuote.quantity) || 1;
      const result = await calculateQuotePrice({
        product_id: Number(productId || 0),
        quantity: qty,
        graphic_width_in: parseFloat(calcGraphicW) || 0,
        graphic_height_in: parseFloat(calcGraphicH) || 0,
        pricing_tier: calcTier,
        setup_fee: parseFloat(calcSetupFee) || 0,
        design_fee: parseFloat(priceDesignFee) || 0,
        shipping: parseFloat(priceShipping) || 0,
        tax_rate: parseFloat(calcTaxRate) || 0,
      });
      setCalcBreakdown(result);
      // Apply: set every size's per-garment price to total / qty.
      const perUnit = +(result.total / qty).toFixed(2);
      setSizeMarkups((prev) => {
        const next: Record<string, string> = { ...prev };
        for (const k of Object.keys(next)) next[k] = perUnit.toFixed(2);
        return next;
      });
      // Mirror the calc setup fee into the rush-fee input (that field is the
      // closest to "additional one-time charges" that currently exists).
      if (parseFloat(calcSetupFee) > 0 && !parseFloat(priceRushFee)) {
        setPriceRushFee(calcSetupFee);
      }
    } catch (err: any) {
      setCalcError(err?.message || 'Calculation failed');
    } finally {
      setCalcLoading(false);
    }
  }

  function handleSendPrice(e: FormEvent) {
    e.preventDefault();
    if (!priceModalQuote) return;
    // Calculate garment total from per-size prices × quantities, aggregated
    // across all line items (or fall back to the legacy sizes column).
    const sizeMap = sizeMapForQuote(priceModalQuote);
    let garmentTotal = 0;
    for (const [size, qty] of Object.entries(sizeMap)) {
      const pricePerItem = parseFloat(sizeMarkups[size] || '0');
      garmentTotal += pricePerItem * Number(qty);
    }
    const designFee = parseFloat(priceDesignFee) || 0;
    const rushFee = parseFloat(priceRushFee) || 0;
    const shipping = parseFloat(priceShipping) || 0;
    const discountPct = Math.min(100, Math.max(0, parseFloat(priceDiscountPct) || 0));
    if (discountPct > 0 && !priceDiscountReason) {
      alert('Pick a reason for the discount — it shows on the customer quote.');
      return;
    }
    // Line-item fees (digitizing, printing on customer-supplied garments,
    // screen setup) are billed charges and belong in the total. They were
    // dropped here entirely, so a quote with $205 of fee lines went out at
    // the garment price alone.
    const lineFees = feeLinesForQuote(priceModalQuote);
    const lineFeesTotal = lineFees.reduce((sum, f) => sum + f.amount, 0);
    // Discount applies to merchandise + fees; shipping and tax come after.
    const discountable = garmentTotal + designFee + rushFee + lineFeesTotal;
    const discountAmount = Math.round(discountable * discountPct) / 100;
    const preTax = discountable - discountAmount + shipping;
    const tax = priceTaxExempt ? 0 : Math.round(preTax * TAX_RATE * 100) / 100;
    const total = preTax + tax;
    const payload = {
      quoteId: String(priceModalQuote.id),
      priceBreakdown: {
        basePrice: garmentTotal, printingCost: 0, designFee, rushFee, total,
        shipping, sizeMarkups, lineFees, lineFeesTotal,
        discountPct, discountReason: priceDiscountReason || null, discountAmount,
        tax, taxExempt: priceTaxExempt, taxRate: TAX_RATE,
      },
      message: priceMessage || undefined,
    };
    console.log('Sending price payload:', JSON.stringify(payload));
    sendPriceMutation.mutate(payload);
  }

  async function openPriceModal(quote: Quote) {
    setPriceModalQuote(quote);
    setPriceItemsOpen(false);
    setPriceBase('');
    setPricePrinting('');
    // On a re-quote, start from what the customer was last sent. Pending
    // quotes keep zero defaults: their breakdown (if any) is the auto
    // estimate, not an admin decision.
    const bd = quote.status === 'quoted' ? quote.price_breakdown : null;
    setPriceDesignFee(String(bd?.designFee ?? 0));
    setPriceRushFee(String(bd?.rushFee ?? 0));
    setPriceShipping(String(bd?.shipping ?? 0));
    setPriceDiscountPct(String(bd?.discountPct ?? 0));
    setPriceDiscountReason(bd?.discountReason ?? '');
    setPriceTaxExempt(bd?.taxExempt ?? false);
    setCostData(null);
    setCostError('');
    setCostStyleQ('');
    setCostColor(quote.color || '');
    void fetchLiveCost('', quote.color || '', quote.id);
    setPriceMessage('');
    // Seed per-size markups from line items (including item.unit_price when
    // available, so the admin starts from what the customer was shown).
    setSizeMarkups(initialMarkups(quote));
    setOpenActionMenu(null);
    // Refetch — the click-handler closure may hold a stale cached quote
    // (e.g. just after a line-items save, before the list query refetches).
    // Pulling the fresh row guarantees we render the latest items + prices.
    try {
      const fresh = await fetchQuote(String(quote.id));
      setPriceModalQuote(fresh);
      setPriceItemsOpen(!(fresh.items ?? []).some((it) => it.product_id));
      setSizeMarkups((prev) => {
        // Don't clobber inputs the user has already typed.
        const seeded = initialMarkups(fresh);
        for (const k of Object.keys(prev)) {
          if (prev[k] && prev[k] !== '') seeded[k] = prev[k];
        }
        return seeded;
      });
    } catch { /* keep the optimistic copy */ }
  }

  function handleAddCategory(e: FormEvent) {
    e.preventDefault();
    createCatMutation.mutate({
      name: catName,
      parentId: catParent || undefined,
      description: catDesc,
    });
  }

  const quotes = quotesQuery.data ?? [];

  // Gang sheet orders, shaped for the dashboard list and interleaved with
  // quotes by date so "Newest first" means what it says.
  //
  // Filtering and search are applied here rather than server-side: the quotes
  // endpoint does its own, and the gang sheet endpoint has no such params, so
  // without this a search would silently hide quotes while leaving every gang
  // sheet on screen.
  //
  // pending_payment and canceled are dropped — an abandoned checkout is not an
  // order, and showing one is how a customer looks like they bought twice.
  const gangSheetRows = useMemo(() => {
    const all = gangSheetOrdersQuery.data ?? [];
    const term = quoteSearch.trim().toLowerCase();
    return all
      .filter((g) => g.status !== 'pending_payment' && g.status !== 'canceled')
      .filter((g) => {
        if (quoteFilter === 'all') return true;
        // Map DTF states onto the dashboard's tabs: money taken and work not
        // finished reads as 'accepted'; finished reads as 'completed'. There
        // is no gang sheet state that means 'pending' or 'quoted' — it is
        // bought outright, never quoted.
        if (quoteFilter === 'accepted') return ['paid', 'in_production', 'ready'].includes(g.status);
        if (quoteFilter === 'completed') return g.status === 'completed';
        return false;
      })
      .filter((g) => {
        if (!term) return true;
        return (g.customer_name ?? '').toLowerCase().includes(term)
          || (g.customer_email ?? '').toLowerCase().includes(term)
          || 'gang sheet'.includes(term);
      });
  }, [gangSheetOrdersQuery.data, quoteFilter, quoteSearch]);

  // Storefront sales, shaped for the pipeline list. Filtering and search run
  // here for the same reason they do for gang sheets: the quotes endpoint
  // does its own, and the store-orders endpoint takes neither, so without
  // this a search would hide quotes while leaving every store order on screen.
  const storeOrderRows = useMemo(() => {
    const all = storeOrdersPipelineQuery.data?.orders ?? [];
    const term = quoteSearch.trim().toLowerCase();
    return all
      .filter((o) => {
        if (quoteFilter === 'all') return true;
        // Map store states onto the quote tabs. A storefront sale is bought
        // outright, so nothing here can read as 'pending' or 'quoted'; money
        // in with work outstanding reads as 'deposit paid' (the 'accepted'
        // tab), out-the-door reads as 'completed', and a reversal is archive
        // material rather than live work.
        if (quoteFilter === 'accepted') return o.status === 'paid' || o.status === 'printing';
        if (quoteFilter === 'in_production') return o.status === 'printing';
        if (quoteFilter === 'completed') return o.status === 'shipped' || o.status === 'delivered';
        if (quoteFilter === 'archived') return o.status === 'refunded' || o.status === 'cancelled';
        return false;
      })
      .filter((o) => {
        if (!term) return true;
        return (o.buyer_name ?? '').toLowerCase().includes(term)
          || (o.buyer_email ?? '').toLowerCase().includes(term)
          || (o.store_name ?? '').toLowerCase().includes(term)
          || storeOrderTitle(o).toLowerCase().includes(term);
      });
  }, [storeOrdersPipelineQuery.data, quoteFilter, quoteSearch]);

  // Invoices with money still owed are open work — they join the pipeline
  // list. Paid invoices stay only in the Invoices section. Search applies
  // here for the same reason it does for gang sheets; the status tabs are
  // quote-specific, so invoices show on 'all' only.
  // Quote → its linked invoice (invoices.quote_id). Once the deposit is
  // paid the server auto-creates this link; the quote row then carries the
  // INVOICE chip and the standalone invoice row is deduped out below.
  const invoiceByQuoteId = useMemo(() => {
    const map = new Map<number, Invoice>();
    for (const inv of (pipelineInvoicesQuery.data ?? []) as Invoice[]) {
      if (inv.quote_id != null) map.set(Number(inv.quote_id), inv);
    }
    return map;
  }, [pipelineInvoicesQuery.data]);

  const invoicePipelineRows = useMemo(() => {
    const all = pipelineInvoicesQuery.data ?? [];
    if (quoteFilter !== 'all') return [];
    const term = quoteSearch.trim().toLowerCase();
    const quoteIds = new Set(quotes.map((q: Quote) => Number(q.id)));
    return all
      .filter((inv: Invoice) => inv.status !== 'paid' && inv.status !== 'cancelled')
      // A quote-linked invoice shows as a chip ON the quote row, not as a
      // second row for the same job.
      .filter((inv: Invoice) => inv.quote_id == null || !quoteIds.has(Number(inv.quote_id)))
      .filter((inv: Invoice) => {
        if (!term) return true;
        return (inv.customer_name ?? '').toLowerCase().includes(term)
          || (inv.customer_email ?? '').toLowerCase().includes(term)
          || (inv.invoice_number ?? '').toLowerCase().includes(term);
      });
  }, [pipelineInvoicesQuery.data, quoteFilter, quoteSearch, quotes]);

  // One list: live work first, newest first inside each group. Gang sheets
  // sort by when the money arrived and fall back to created_at for the rare
  // row with no paid_at.
  //
  // Finished jobs sink to the bottom rather than leaving the list (the
  // status tabs are still how you see only one kind). Two thirds of the
  // quote table is `completed` — 65 of them against a handful in production
  // — so date order alone buried today's live work under last week's
  // finished work.
  const dashboardRows = useMemo(() => {
    const rows: DashboardRow[] = [
      ...quotes.map((q: Quote) => ({
        kind: 'quote' as const,
        at: new Date(q.created_at || q.createdAt).getTime(),
        quote: q,
      })),
      ...gangSheetRows.map((g) => ({
        kind: 'gangsheet' as const,
        at: new Date(g.paid_at || g.created_at).getTime(),
        order: g,
      })),
      ...invoicePipelineRows.map((inv: Invoice) => ({
        kind: 'invoice' as const,
        at: new Date(inv.created_at).getTime(),
        invoice: inv,
      })),
      ...storeOrderRows.map((o) => ({
        kind: 'storeorder' as const,
        at: new Date(o.created_at).getTime(),
        order: o,
      })),
    ];
    // A row is finished when the job is handed over or dead: completed or
    // rejected for a quote, completed for a gang sheet. Pipeline invoices
    // are open money by construction (paid and cancelled ones are filtered
    // out upstream), so none of them is ever finished here.
    const isFinished = (row: DashboardRow): boolean => {
      if (row.kind === 'quote') return quoteIsDone(row.quote.status);
      if (row.kind === 'gangsheet') return row.order.status === 'completed';
      if (row.kind === 'storeorder') return storeOrderIsDone(row.order.status);
      return false;
    };
    return rows.sort((a, b) => {
      const fa = isFinished(a) ? 1 : 0;
      const fb = isFinished(b) ? 1 : 0;
      if (fa !== fb) return fa - fb;
      return b.at - a.at;
    });
  }, [quotes, gangSheetRows, invoicePipelineRows, storeOrderRows]);

  // When deep-linked to a specific quote (?id=X), scroll the row into view
  // and clear the highlight after a few seconds so it doesn't stick forever.
  useEffect(() => {
    if (highlightedQuoteId === null || activeSection !== 'quotes') return;
    if (!quotes.some((q: Quote) => String(q.id) === highlightedQuoteId)) return;
    const el = document.getElementById(`quote-${highlightedQuoteId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const t = setTimeout(() => setHighlightedQuoteId(null), 4000);
    return () => clearTimeout(t);
  }, [highlightedQuoteId, activeSection, quotes]);
  const products = productsQuery.data?.products ?? [];
  const productTotal = productsQuery.data?.total ?? 0;
  const productTotalPages = productsQuery.data?.totalPages ?? 1;
  const categories = categoriesQuery.data ?? [];
  const designs = designsQuery.data ?? [];
  const customers = customersQuery.data ?? [];
  // Filtered + sorted view for the Customers table only — `customers` stays
  // raw because the invoice customer-autocomplete searches the full list.
  const customersView = useMemo(() => {
    let list = customers;
    if (customerTypeFilter !== 'all') {
      list = list.filter((c) => (customerTypeFilter === 'buying' ? c.buying : !c.buying));
    }
    if (customerKindFilter !== 'all') {
      list = list.filter((c) => String(c.id).startsWith('guest:') === (customerKindFilter === 'guests'));
    }
    const { key, dir } = customerSort;
    const mul = dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      const av = customerSortValue(a, key);
      const bv = customerSortValue(b, key);
      if (av < bv) return -mul;
      if (av > bv) return mul;
      return 0;
    });
  }, [customers, customerSort, customerTypeFilter, customerKindFilter]);
  const toggleCustomerSort = (k: CustomerSortKey) =>
    setCustomerSort((prev) => (prev.key === k
      ? { key: k, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
      : { key: k, dir: CUSTOMER_SORT_DEFAULT_DIR[k] }));
  const orders = ordersQuery.data ?? [];
  const invoices = invoicesQuery.data ?? [];
  // List-view rows after the free-text search (invoice #, customer, email).
  const invoiceSearchQ = invoiceSearch.trim().toLowerCase();
  const searchedInvoices = invoiceSearchQ
    ? invoices.filter((inv: Invoice) =>
        [inv.invoice_number, orderNumber(inv.quote_id), inv.quote_id, inv.customer_name, inv.customer_email]
          .some((v) => String(v || '').toLowerCase().includes(invoiceSearchQ)))
    : invoices;
  const visibleInvoices = useMemo(() => {
    if (!invoiceSort) return searchedInvoices;
    const { key, dir } = invoiceSort;
    const sign = dir === 'asc' ? 1 : -1;
    const val = (inv: Invoice): number | string => {
      switch (key) {
        case 'created_at': return new Date(inv.created_at).getTime() || 0;
        case 'quote_id': return inv.quote_id == null ? -Infinity : Number(inv.quote_id);
        case 'total': case 'amount_paid': case 'amount_due': return Number(inv[key]) || 0;
        default: return String(inv[key] ?? '').toLowerCase();
      }
    };
    return [...searchedInvoices].sort((a, b) => {
      const av = val(a), bv = val(b);
      if (av === bv) return 0;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sign;
      return String(av).localeCompare(String(bv), undefined, { numeric: true }) * sign;
    });
  }, [searchedInvoices, invoiceSort]);
  const invoiceSortTh = (key: InvoiceSortKey, label: string, right = false) => {
    const active = invoiceSort?.key === key;
    return (
      <th
        onClick={() => toggleInvoiceSort(key)}
        aria-sort={active ? (invoiceSort!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
        title={`Sort by ${label.toLowerCase()}`}
        className={`px-3 py-2 font-medium whitespace-nowrap cursor-pointer select-none hover:text-gray-900 ${right ? 'text-right' : ''} ${active ? 'text-gray-900' : ''}`}
      >
        <span className={`inline-flex items-center gap-1 ${right ? 'flex-row-reverse' : ''}`}>
          {label}
          <ChevronDown className={`w-3 h-3 transition-transform ${active ? (invoiceSort!.dir === 'asc' ? 'rotate-180' : '') : 'opacity-25'}`} />
        </span>
      </th>
    );
  };
  const invoiceSearchProducts = invoiceProductsQuery.data?.products ?? [];
  const customProducts = customProductsQuery.data ?? [];
  const matchingCustomProducts = invoiceProductSearchTerm.length >= 2
    ? customProducts.filter((cp: CustomProduct) => cp.name.toLowerCase().includes(invoiceProductSearchTerm.toLowerCase()))
    : [];
  const customerDetail = customerDetailQuery.data ?? null;

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Mobile overlay */}
      {sidebarOpen && <div className="fixed inset-0 bg-black/50 z-20 md:hidden" onClick={() => setSidebarOpen(false)} />}

      {/* Sidebar — mobile-only slide-in since 2026-09-09; desktop uses the
          fixed top nav bar below instead (Kevin's call). */}
      <aside className={`fixed left-0 top-0 bottom-0 w-64 bg-gray-900 text-white flex flex-col z-30 transition-transform duration-200 md:hidden ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="p-6 border-b border-gray-800 flex items-center gap-3">
          <img src="https://tshirtbrothers.atl1.cdn.digitaloceanspaces.com/assets/v1/tsb-logo.png" alt="TSB" className="h-8 w-8 object-contain" />
          <h1 className="font-display text-xl font-bold tracking-tight">Admin</h1>
          <Link
            to="/"
            className="ml-auto flex items-center gap-1 text-xs text-gray-300 hover:text-white bg-gray-800 hover:bg-gray-700 px-2 py-1 rounded"
            title="Back to site"
          >
            <ArrowLeft className="w-3 h-3" />
            Site
          </Link>
        </div>

        <nav className="flex-1 min-h-0 overflow-y-auto py-4 px-3 space-y-4">
          {NAV_GROUPS.map((group, gi) => (
            <div key={gi} className="space-y-1">
              {group.label && (
                <div className="px-3 pt-1 pb-1 text-[10px] font-semibold text-gray-500 uppercase tracking-wider">
                  {group.label}
                </div>
              )}
              {group.items.map((item) => {
                const { key, label, icon: Icon } = item;
                // External-route items (e.g. Design Studio → /design) are
                // rendered as Link, not button — they navigate away from /admin.
                if ('to' in item && item.to) {
                  if (item.external) {
                    return (
                      <a
                        key={key}
                        href={item.to}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setSidebarOpen(false)}
                        className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors text-gray-400 hover:text-white hover:bg-gray-800"
                      >
                        <Icon className="w-4 h-4" />
                        <span className="flex-1 text-left">{label}</span>
                        <ArrowLeft className="w-3 h-3 rotate-180 opacity-50" />
                      </a>
                    );
                  }
                  return (
                    <Link
                      key={key}
                      to={item.to}
                      onClick={() => setSidebarOpen(false)}
                      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors text-gray-400 hover:text-white hover:bg-gray-800"
                    >
                      <Icon className="w-4 h-4" />
                      <span className="flex-1 text-left">{label}</span>
                      <ArrowLeft className="w-3 h-3 rotate-180 opacity-50" />
                    </Link>
                  );
                }
                // Pipeline shows the badge for *both* pending quotes AND active
                // orders, since Orders is now a status filter inside Pipeline.
                const pendingCount = key === 'quotes' ? Number(countsQuery.data?.pending_quotes || 0) : 0;
                const activeOrdersCount = key === 'quotes' ? Number(countsQuery.data?.active_orders || 0) : 0;
                // Texts carries its own badge: unread customer replies.
                const badgeCount = pendingCount + activeOrdersCount + (key === 'texts' ? unreadTexts : 0);
                return (
                  <button
                    key={key}
                    onClick={() => { setActiveSection(key as Section); setSidebarOpen(false); }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                      activeSection === key
                        ? 'bg-red-600 text-white'
                        : 'text-gray-400 hover:text-white hover:bg-gray-800'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span className="flex-1 text-left">{label}</span>
                    {badgeCount > 0 && (
                      <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                        activeSection === key
                          ? 'bg-white text-red-600'
                          : 'bg-red-600 text-white'
                      }`}>
                        {badgeCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="p-4 border-t border-gray-800 space-y-2">
          <Link
            to="/"
            className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-gray-400 hover:text-white hover:bg-gray-800 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Site
          </Link>
          <button
            onClick={handleSignOut}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-gray-400 hover:text-white hover:bg-gray-800 transition-colors"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Desktop top nav (md+) — horizontal header with group dropdowns,
          replacing the old permanent sidebar. */}
      <header className="hidden md:flex fixed top-0 left-0 right-0 z-30 h-16 items-center gap-1 bg-gray-900 px-4 text-white shadow">
        <img src="https://tshirtbrothers.atl1.cdn.digitaloceanspaces.com/assets/v1/tsb-logo.png" alt="TSB" className="h-7 w-7 object-contain" />
        <span className="font-display mr-3 text-lg font-bold tracking-tight">Admin</span>
        {NAV_GROUPS.map((group, gi) => {
          // Per-item badges, summed onto the group button so an unread text
          // is visible with the Workflow menu closed.
          const itemBadgeFor = (key: string) =>
            key === 'quotes'
              ? Number(countsQuery.data?.pending_quotes || 0) + Number(countsQuery.data?.active_orders || 0)
              : key === 'texts' ? unreadTexts : 0;
          const badgeCount = group.items.reduce((sum, i) => sum + itemBadgeFor(i.key), 0);
          // The trailing label-less group is just Settings — render its
          // items as direct buttons instead of a one-item dropdown.
          if (!group.label) {
            return group.items.map((item) => (
              <button
                key={item.key}
                onClick={() => { setActiveSection(item.key as Section); setOpenNavGroup(null); }}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                  activeSection === item.key ? 'bg-orange-500 text-white' : 'text-gray-300 hover:bg-gray-800 hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ));
          }
          const groupActive = group.items.some((i) => !('to' in i && i.to) && i.key === activeSection);
          return (
            <div key={gi} className="relative">
              <button
                onClick={() => setOpenNavGroup(openNavGroup === group.label ? null : group.label)}
                className={`flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                  groupActive ? 'bg-orange-500 text-white' : 'text-gray-300 hover:bg-gray-800 hover:text-white'
                }`}
              >
                {group.label}
                {badgeCount > 0 && (
                  <span className="ml-0.5 rounded-full bg-white px-1.5 text-[10px] font-bold text-orange-600">{badgeCount}</span>
                )}
                <ChevronDown className={`h-3 w-3 transition-transform ${openNavGroup === group.label ? 'rotate-180' : ''}`} />
              </button>
              {openNavGroup === group.label && (
                <div className="absolute left-0 top-full z-40 mt-1 w-56 rounded-lg border border-gray-700 bg-gray-900 py-2 shadow-xl">
                  {group.items.map((item) => {
                    const { key, label, icon: Icon } = item;
                    if ('to' in item && item.to) {
                      if (item.external) {
                        return (
                          <a
                            key={key}
                            href={item.to}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => setOpenNavGroup(null)}
                            className="flex w-full items-center gap-3 px-4 py-2 text-sm font-medium text-gray-300 hover:bg-gray-800 hover:text-white"
                          >
                            <Icon className="h-4 w-4" />
                            <span className="flex-1 text-left">{label}</span>
                            <ArrowLeft className="h-3 w-3 rotate-180 opacity-50" />
                          </a>
                        );
                      }
                      return (
                        <Link
                          key={key}
                          to={item.to}
                          onClick={() => setOpenNavGroup(null)}
                          className="flex w-full items-center gap-3 px-4 py-2 text-sm font-medium text-gray-300 hover:bg-gray-800 hover:text-white"
                        >
                          <Icon className="h-4 w-4" />
                          <span className="flex-1 text-left">{label}</span>
                          <ArrowLeft className="h-3 w-3 rotate-180 opacity-50" />
                        </Link>
                      );
                    }
                    const itemBadge = itemBadgeFor(key);
                    return (
                      <button
                        key={key}
                        onClick={() => { setActiveSection(key as Section); setOpenNavGroup(null); }}
                        className={`flex w-full items-center gap-3 px-4 py-2 text-sm font-medium ${
                          activeSection === key ? 'bg-orange-500 text-white' : 'text-gray-300 hover:bg-gray-800 hover:text-white'
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                        <span className="flex-1 text-left">{label}</span>
                        {itemBadge > 0 && (
                          <span className="rounded-full bg-orange-500 px-2 py-0.5 text-xs font-bold text-white">{itemBadge}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
        <div className="ml-auto flex items-center gap-2">
          <Link
            to="/"
            className="flex items-center gap-1.5 rounded-lg bg-gray-800 px-3 py-1.5 text-sm font-medium text-gray-300 hover:bg-gray-700 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> View Site
          </Link>
          <button
            onClick={handleSignOut}
            className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-gray-400 hover:bg-gray-800 hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" /> Sign Out
          </button>
        </div>
      </header>
      {/* Click-away closer for the top-nav dropdowns */}
      {openNavGroup && <div className="fixed inset-0 z-20 hidden md:block" onClick={() => setOpenNavGroup(null)} />}

      {/* Main Content */}
      <main className="p-4 pt-16 md:pt-20 lg:p-8 lg:pt-20">
        {/* Mobile header */}
        <div className="fixed top-0 left-0 right-0 z-20 flex items-center gap-3 bg-white border-b border-gray-200 px-4 py-3 md:hidden">
          <button onClick={() => setSidebarOpen(true)} className="p-1.5 rounded-lg border border-gray-200 hover:bg-gray-50">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" /></svg>
          </button>
          <span className="font-display font-bold text-gray-900">Admin</span>
          <Link
            to="/"
            className="ml-auto flex items-center gap-1.5 text-sm font-medium text-white bg-red-600 hover:bg-red-700 px-3 py-1.5 rounded-lg"
          >
            <ArrowLeft className="w-4 h-4" />
            View Site
          </Link>
        </div>
        {/* Dashboard — stats overview only. The quote pipeline moved to its
            own Quotes section (Kevin, 2026-09-09: "Quotes should have a
            link and not be included in dashboard"). */}
        {activeSection === 'dashboard' && <ShopStatusCard />}
        {activeSection === 'dashboard' && <ReferralAnalyticsCard />}
        {activeSection === 'dashboard' && (
          <OpsDashboard
            onOpenQuotes={(filter) => {
              if (filter) setQuoteFilter(filter as QuoteFilter);
              setActiveSection('quotes');
            }}
            onOpenQuoteId={(id) => { setActiveSection('quotes'); setQuoteFilter('all'); setHighlightedQuoteId(String(id)); }}
            onOpenInvoices={() => setActiveSection('invoices')}
            onOpenCustomers={() => setActiveSection('customers')}
            onNewInvoice={() => { setActiveSection('invoices'); setInvoiceView('create'); }}
            onQuickBill={() => setQuickBillOpen(true)}
            onNewCustomer={() => { setActiveSection('customers'); setShowCustomerForm(true); }}
            onNewJob={() => setActiveSection('gangsheet')}
            toast={toast}
          />
        )}

        {/* Quotes pipeline — search / filter / list */}
        {activeSection === 'quotes' && (
          <div>
            <div className="flex items-center justify-between mb-4 md:mb-6">
              <h2 className="text-xl md:text-2xl font-display font-bold text-gray-900">Quotes</h2>
              <p className="text-xs text-gray-500 hidden sm:block">Quotes, accepted orders, web store sales, and completed jobs in one list</p>
            </div>

            {/* Search + Sort */}
            <div className="flex flex-col sm:flex-row gap-2 mb-3">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  type="search"
                  placeholder="Search customer, email, product..."
                  value={quoteSearch}
                  onChange={(e) => setQuoteSearch(e.target.value)}
                  className="w-full pl-10 pr-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                  style={{ fontSize: '16px' }}
                />
              </div>
              <select
                value={quoteSort}
                onChange={(e) => setQuoteSort(e.target.value as 'newest' | 'date_needed')}
                className="border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                style={{ fontSize: '16px' }}
              >
                <option value="newest">Newest first</option>
                <option value="date_needed">Date needed (urgent first)</option>
              </select>
            </div>

            {/* Filter Tabs - scrollable on mobile */}
            <div className="flex gap-1 mb-4 md:mb-6 bg-gray-100 rounded-lg p-1 w-full md:w-fit overflow-x-auto">
              {/* The ladder, in travel order, so the tab strip doubles as a
                  map of where a job goes next. */}
              {(['all', 'pending', 'quoted', 'accepted', 'awaiting_approval', 'approved', 'in_production', 'ready', 'completed', 'archived'] as QuoteFilter[]).map((f) => (
                <button
                  key={f}
                  onClick={() => setQuoteFilter(f)}
                  className={`px-3 md:px-4 py-1.5 rounded-md text-sm font-medium capitalize transition-colors whitespace-nowrap flex-shrink-0 ${
                    quoteFilter === f
                      ? 'bg-white text-gray-900 shadow-sm'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  {f === 'accepted' ? 'deposit paid' : f.replace(/_/g, ' ')}
                </button>
              ))}
            </div>

            {/* Non-responsive archive: marketing/geo rollup + non-buying
                customer list. Quotes land here automatically 14 days after
                the customer goes quiet (scheduler job). */}
            {quoteFilter === 'archived' && (
              <div className="mb-6 space-y-4">
                <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-sm text-amber-800">
                  Quotes expire after <strong>14 days</strong> without a response — unaccepted and unpaid quotes move here automatically, and the customer is recorded below as a non-buying customer for marketing follow-up.
                </div>
                {archiveAnalyticsQuery.data && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {[
                      { label: 'Archived quotes', value: archiveAnalyticsQuery.data.totals.archived_quotes },
                      { label: 'Non-buying customers', value: archiveAnalyticsQuery.data.non_buying_customers },
                      { label: 'Unique emails', value: archiveAnalyticsQuery.data.totals.unique_customers },
                      { label: 'Lost quote value', value: `$${Number(archiveAnalyticsQuery.data.totals.lost_quote_value || 0).toLocaleString()}` },
                    ].map((t) => (
                      <div key={t.label} className="bg-white rounded-xl border border-gray-200 p-4">
                        <p className="text-2xl font-bold text-gray-900">{t.value}</p>
                        <p className="text-xs text-gray-500 mt-1">{t.label}</p>
                      </div>
                    ))}
                  </div>
                )}
                {archiveAnalyticsQuery.data && (archiveAnalyticsQuery.data.by_state.length > 0 || archiveAnalyticsQuery.data.by_city.length > 0) && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {archiveAnalyticsQuery.data.by_state.length > 0 && (
                      <div className="bg-white rounded-xl border border-gray-200 p-4">
                        <p className="text-xs font-semibold text-gray-500 uppercase mb-2">By state</p>
                        {archiveAnalyticsQuery.data.by_state.map((r) => (
                          <div key={r.state} className="flex justify-between text-sm py-0.5"><span>{r.state}</span><span className="font-semibold">{r.count}</span></div>
                        ))}
                      </div>
                    )}
                    {archiveAnalyticsQuery.data.by_city.length > 0 && (
                      <div className="bg-white rounded-xl border border-gray-200 p-4">
                        <p className="text-xs font-semibold text-gray-500 uppercase mb-2">By city</p>
                        {archiveAnalyticsQuery.data.by_city.map((r, i) => (
                          <div key={i} className="flex justify-between text-sm py-0.5"><span>{r.city}{r.state ? `, ${r.state}` : ''}</span><span className="font-semibold">{r.count}</span></div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {(nonBuyingQuery.data?.length ?? 0) > 0 && (
                  <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
                    <p className="text-xs font-semibold text-gray-500 uppercase px-4 pt-4 pb-2">Non-buying customers ({nonBuyingQuery.data!.length})</p>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs text-gray-400 border-b border-gray-100">
                            <th className="px-4 py-2 font-medium">Name</th>
                            <th className="px-4 py-2 font-medium">Email</th>
                            <th className="px-4 py-2 font-medium">Phone</th>
                            <th className="px-4 py-2 font-medium">Location</th>
                            <th className="px-4 py-2 font-medium text-right">Quotes</th>
                            <th className="px-4 py-2 font-medium text-right">Quoted value</th>
                            <th className="px-4 py-2 font-medium">Last quote</th>
                          </tr>
                        </thead>
                        <tbody>
                          {nonBuyingQuery.data!.map((c) => (
                            <tr key={c.id} className="border-b border-gray-50 last:border-0">
                              <td className="px-4 py-2 font-medium text-gray-900">{c.name || '—'}</td>
                              <td className="px-4 py-2 text-gray-600">{c.email}</td>
                              <td className="px-4 py-2 text-gray-600">{c.phone || '—'}</td>
                              <td className="px-4 py-2 text-gray-600">{[c.city, c.state].filter(Boolean).join(', ') || '—'}</td>
                              <td className="px-4 py-2 text-right">{c.quote_count}</td>
                              <td className="px-4 py-2 text-right">${Number(c.total_quoted_value || 0).toLocaleString()}</td>
                              <td className="px-4 py-2 text-gray-500">{c.last_quote_at ? new Date(c.last_quote_at).toLocaleDateString() : '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Mobile card view */}
            <div className="lg:hidden space-y-3">
              {quotesQuery.isLoading ? (
                <div className="text-center py-12 text-gray-400"><Loader2 className="w-6 h-6 animate-spin mx-auto" /></div>
              ) : dashboardRows.length === 0 ? (
                <div className="text-center py-12 text-gray-400 bg-white rounded-xl border border-gray-200">No quotes found</div>
              ) : dashboardRows.map((row) => {
                if (row.kind === 'gangsheet') {
                  return <GangSheetCard key={`gs-${row.order.id}`} order={row.order} />;
                }
                if (row.kind === 'storeorder') {
                  return <StoreOrderCard key={`so-${row.order.id}`} order={row.order} />;
                }
                if (row.kind === 'invoice') {
                  return (
                    <InvoicePipelineCard
                      key={`inv-${row.invoice.id}`}
                      inv={row.invoice}
                      onOpen={(inv) => { setActiveSection('invoices'); openInvoiceEditor(inv); }}
                    />
                  );
                }
                const q = row.quote;
                const needed = q.date_needed ? new Date(q.date_needed) : null;
                const daysUntil = needed ? Math.ceil((needed.getTime() - Date.now()) / (1000 * 60 * 60 * 24)) : null;
                const isRush = daysUntil !== null && daysUntil <= 7;
                const cardOpen = expandedQuoteCards.has(String(q.id));
                return (
                <div
                  key={q.id}
                  id={`quote-${q.id}`}
                  onClick={() => setDetailQuote(q)}
                  className={`bg-white rounded-xl border p-4 space-y-3 cursor-pointer active:bg-gray-50 ${highlightedQuoteId === String(q.id) ? 'border-orange-400 ring-2 ring-orange-300 bg-orange-50' : isRush ? 'border-orange-300 ring-1 ring-orange-200' : 'border-gray-200'}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-gray-900 truncate">
                        {q.customer_name || q.customerName}
                        <span className="ml-2 font-mono font-normal text-xs text-gray-500">{orderNumber(q.id)}</span>
                      </p>
                      <a href={`mailto:${q.customer_email || q.customerEmail}`} className="text-xs text-blue-600 truncate block">{q.customer_email || q.customerEmail}</a>
                      {(q.customer_phone || q.customerPhone) && (
                        <a href={`tel:${q.customer_phone || q.customerPhone}`} className="text-xs text-blue-600 block">{q.customer_phone || q.customerPhone}</a>
                      )}
                    </div>
                    <div className="flex flex-col items-end gap-1 flex-shrink-0">
                      <StatusBadge status={q.status} archiveReason={(q as any).archive_reason} />
                      <BlanksBadge status={(q as any).blanks_status} poNumber={(q as any).blanks_po_number} />
                      {isRush && (
                        <span className="text-[10px] font-bold text-white bg-orange-500 px-2 py-0.5 rounded-full">
                          {daysUntil !== null && daysUntil < 0 ? 'OVERDUE' : daysUntil === 0 ? 'TODAY' : `${daysUntil}d`}
                        </span>
                      )}
                      {(q as Quote & { triage?: { urgency?: string; complexity?: string; summary?: string } }).triage?.urgency && (
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          (q as Quote & { triage?: { urgency?: string } }).triage?.urgency === 'rush' ? 'bg-red-600 text-white' :
                          (q as Quote & { triage?: { urgency?: string } }).triage?.urgency === 'high' ? 'bg-red-100 text-red-700' :
                          (q as Quote & { triage?: { urgency?: string } }).triage?.urgency === 'medium' ? 'bg-yellow-100 text-yellow-700' :
                          'bg-green-100 text-green-700'
                        }`}>
                          {(q as Quote & { triage?: { urgency?: string } }).triage?.urgency?.toUpperCase()}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5">
                    {/* Collapsed cards keep a thumbnail of the customer's
                        graphic (Kevin 2026-10-06) — expanding swaps it for
                        the full-width preview below. */}
                    {!cardOpen && (q.mockup_image_url || q.design_url) && (
                      <img
                        src={q.mockup_image_url || q.design_url || ''}
                        alt="Customer design"
                        className={`w-12 h-12 shrink-0 object-contain rounded-lg ${ART_TILE}`}
                      />
                    )}
                    <div className="text-sm text-gray-700 min-w-0">
                      <span className="font-medium">{q.quantity}×</span> {q.product_name || q.productName}
                      {q.color && <span className="text-gray-500"> · {q.color}</span>}
                    </div>
                  </div>
                  {cardOpen && (q.mockup_image_url || q.design_url) && (
                    <div className="mt-1">
                      <img src={q.mockup_image_url || q.design_url || ''} alt="Customer design" className={`w-full max-h-40 object-contain rounded-lg ${ART_TILE}`} />
                    </div>
                  )}
                  {cardOpen && q.extra_design_urls && q.extra_design_urls.length > 0 && (
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {q.extra_design_urls.map((u, i) => (
                        <a key={`${u}-${i}`} href={u} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="block">
                          <img src={u} alt={`Extra design ${i + 1}`} className={`w-full h-20 object-contain rounded ${ART_TILE}`} />
                        </a>
                      ))}
                    </div>
                  )}
                  {cardOpen && (
                  <div className="flex items-center gap-2 text-xs text-gray-600" onClick={(e) => e.stopPropagation()}>
                    <span className="font-medium">Due:</span>
                    <DueDateCell
                      value={q.date_needed}
                      done={quoteIsDone(q.status)}
                      saving={dueDateMutation.isPending && dueDateMutation.variables?.id === String(q.id)}
                      onChange={(date) => dueDateMutation.mutate({ id: String(q.id), date })}
                    />
                  </div>
                  )}
                  {cardOpen && q.notes && (
                    <div className="text-xs text-gray-600 bg-yellow-50 border border-yellow-200 rounded px-2 py-1 line-clamp-2">
                      <span className="font-medium">Note:</span> {q.notes}
                    </div>
                  )}
                  {cardOpen && q.admin_notes && (
                    <div className="text-xs text-gray-700 bg-blue-50 border border-blue-200 rounded px-2 py-1 line-clamp-2">
                      <span className="font-medium">Internal:</span> {q.admin_notes}
                    </div>
                  )}
                  <div className="flex items-center justify-between text-xs text-gray-500">
                    <span>Created {new Date(q.created_at || q.createdAt).toLocaleDateString()}</span>
                    <span className="flex items-center gap-2">
                      <span className={paidState(q).className}>{paidState(q).label}</span>
                      {q.estimated_price != null && (
                        <span className="font-semibold text-gray-900">${Number(q.estimated_price).toFixed(2)}</span>
                      )}
                      <button
                        type="button"
                        aria-label={cardOpen ? 'Collapse quote card' : 'Expand quote card'}
                        aria-expanded={cardOpen}
                        onClick={(e) => { e.stopPropagation(); toggleQuoteCard(String(q.id)); }}
                        className="h-7 w-7 -my-1 flex items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"
                      >
                        <ChevronDown className={`w-4 h-4 transition-transform ${cardOpen ? 'rotate-180' : ''}`} />
                      </button>
                    </span>
                  </div>
                  {cardOpen && (
                  <div className="flex flex-wrap gap-2 pt-1 border-t border-gray-100" onClick={(e) => e.stopPropagation()}>
                    {(q.status === 'pending' || q.status === 'reviewed' || q.status === 'quoted') && (
                      <button
                        onClick={(e) => { e.stopPropagation(); openPriceModal(q); }}
                        className="text-xs font-medium text-purple-700 bg-purple-50 px-3 py-1.5 rounded-lg flex items-center gap-1"
                      >
                        <DollarSign className="w-3 h-3" />
                        {q.status === 'quoted' ? 'Re-Quote' : 'Send Price'}
                      </button>
                    )}
                    {(q.design_url || q.mockup_image_url) && (
                      <>
                        <button
                          onClick={(e) => { e.stopPropagation(); sendQuoteToArtLibrary(q); }}
                          className="text-xs font-medium text-orange-700 bg-orange-50 px-3 py-1.5 rounded-lg flex items-center gap-1"
                        >
                          <FolderOpen className="w-3 h-3" />
                          Art Library
                        </button>
                        <button
                          onClick={(e) => { e.stopPropagation(); downloadQuoteGraphic(q); }}
                          className="text-xs font-medium text-gray-700 bg-gray-100 px-3 py-1.5 rounded-lg flex items-center gap-1"
                        >
                          <Download className="w-3 h-3" />
                          Download
                        </button>
                      </>
                    )}
                    {(q.status === 'accepted' || q.status === 'completed') && (
                      <button
                        onClick={(e) => { e.stopPropagation(); convertQuoteToInvoice(q); }}
                        className="text-xs font-medium text-emerald-700 bg-emerald-50 px-3 py-1.5 rounded-lg flex items-center gap-1"
                      >
                        <Receipt className="w-3 h-3" />
                        Invoice
                      </button>
                    )}
                    {q.status !== 'rejected' && q.status !== 'completed' && (
                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (await confirmDestructive(`Reject quote from ${q.customer_name || q.customerName || 'this customer'}? They will not be billed.`)) {
                            statusMutation.mutate({ id: q.id, status: 'rejected' });
                          }
                        }}
                        className="text-xs font-medium text-gray-600 bg-gray-100 px-3 py-1.5 rounded-lg"
                      >
                        Reject
                      </button>
                    )}
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (await confirmDestructive('Delete this quote? This cannot be undone.')) {
                          deleteQuoteMutation.mutate(String(q.id));
                        }
                      }}
                      className="text-xs font-medium text-red-600 bg-red-50 px-3 py-1.5 rounded-lg flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" />
                      Delete
                    </button>
                  </div>
                  )}
                </div>
                );
              })}
            </div>

            {/* Desktop table view */}
            <div className="hidden lg:block bg-white rounded-xl border border-gray-200 overflow-x-auto">
                <table className="w-full table-fixed text-sm">
                  {/* Fixed layout so all eleven columns fit the viewport
                      instead of pushing Cost/Status/Actions into a sideways
                      scroll. The narrow columns hold their content; the three
                      text columns split what's left and truncate. Every row
                      type here — quote, invoice, gang sheet — renders these
                      same eleven cells in this order. */}
                  <colgroup>
                    {/* The eight narrow columns are sized to their widest real
                        value; Customer, Email and Product are left unsized so
                        they split whatever is left over and truncate. Giving
                        those three percentages instead would only fit above
                        ~1500px — below that the fixed pixels plus the
                        percentage share exceed the table and the sideways
                        scroll comes back. */}
                    <col className="w-[52px]" />{/* Art */}
                    <col className="w-[88px]" />{/* Date */}
                    <col className="w-[80px]" />{/* Order # */}
                    <col className="w-[96px]" />{/* Due */}
                    <col />{/* Customer */}
                    <col />{/* Email */}
                    <col />{/* Product */}
                    <col className="w-[40px]" />{/* Qty */}
                    <col className="w-[96px]" />{/* Cost */}
                    <col className="w-[116px]" />{/* Status */}
                    <col className="w-[76px]" />{/* Actions */}
                  </colgroup>
                  <thead>
                    {/* Phone rides under the name and colour under the product
                        rather than each taking a column — nine columns of one
                        value each is unreadable at shop-laptop width. */}
                    <tr className="bg-gray-50 text-left text-gray-500 text-xs">
                      <th className="px-3 py-2 font-medium whitespace-nowrap">Art</th>
                      <th className="px-3 py-2 font-medium whitespace-nowrap">Date</th>
                      <th className="px-3 py-2 font-medium whitespace-nowrap">Order #</th>
                      {/* Due date, colour-coded by runway: red past due,
                          orange today, amber inside 2 days, yellow inside a
                          week, green beyond. Editable in place on quotes. */}
                      <th className="px-3 py-2 font-medium whitespace-nowrap" title="Red = overdue · Orange = today · Amber = 1-2 days · Yellow = this week · Green = more than a week">Due</th>
                      <th className="px-3 py-2 font-medium whitespace-nowrap">Customer</th>
                      <th className="px-3 py-2 font-medium whitespace-nowrap">Email</th>
                      <th className="px-3 py-2 font-medium whitespace-nowrap">Product</th>
                      <th className="px-3 py-2 font-medium text-right whitespace-nowrap">Qty</th>
                      <th className="px-3 py-2 font-medium text-right whitespace-nowrap">Cost</th>
                      <th className="px-3 py-2 font-medium whitespace-nowrap">Status</th>
                      <th className="px-3 py-2 font-medium whitespace-nowrap">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {dashboardRows.map((row) => row.kind === 'gangsheet' ? (
                      <GangSheetRow key={`gs-${row.order.id}`} order={row.order} />
                    ) : row.kind === 'storeorder' ? (
                      <StoreOrderRow key={`so-${row.order.id}`} order={row.order} />
                    ) : row.kind === 'invoice' ? (
                      <InvoicePipelineRow
                        key={`inv-${row.invoice.id}`}
                        inv={row.invoice}
                        onOpen={(inv) => { setActiveSection('invoices'); openInvoiceEditor(inv); }}
                        onArchived={() => {
                          toast('Invoice archived');
                          queryClient.invalidateQueries({ queryKey: ['admin', 'pipeline-invoices'] });
                          queryClient.invalidateQueries({ queryKey: ['admin', 'invoices'] });
                        }}
                      />
                    ) : (() => { const q = row.quote; return (
                      <tr key={q.id} id={`quote-${q.id}`} onClick={() => setDetailQuote(q)} className={`hover:bg-gray-50 cursor-pointer ${highlightedQuoteId === String(q.id) ? 'bg-orange-50' : ''}`}>
                        <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => setFilesQuote(q)}
                            title={`${quoteArtwork(q).length} file(s) — click to view all`}
                            className="block rounded hover:ring-2 hover:ring-red-300"
                          >
                            <ArtThumb urls={quoteArtwork(q)} preview={q.mockup_image_url} alt={`Artwork for ${q.customer_name || q.customerName}`} />
                          </button>
                        </td>
                        <td className="px-3 py-2 text-gray-600 whitespace-nowrap">
                          {new Date(q.created_at || q.createdAt).toLocaleDateString()}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap font-mono text-xs" onClick={(e) => e.stopPropagation()}>
                          <a href={`/admin/order/${q.id}`} className="text-gray-700 hover:text-red-600 hover:underline" title="Open the order">{orderNumber(q.id)}</a>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <DueDateCell
                            value={q.date_needed}
                            done={quoteIsDone(q.status)}
                            saving={dueDateMutation.isPending && dueDateMutation.variables?.id === String(q.id)}
                            onChange={(date) => dueDateMutation.mutate({ id: String(q.id), date })}
                          />
                        </td>
                        <td className="px-3 py-2 text-gray-900">
                          <div className="truncate" title={q.customer_name || q.customerName}>{q.customer_name || q.customerName}</div>
                          {(q.customer_phone || q.customerPhone) && (
                            <a
                              href={`tel:${q.customer_phone || q.customerPhone}`}
                              onClick={(e) => e.stopPropagation()}
                              className="text-[11px] text-gray-500 hover:text-red-600"
                            >
                              {q.customer_phone || q.customerPhone}
                            </a>
                          )}
                        </td>
                        <td className="px-3 py-2 text-gray-600"><div className="truncate" title={q.customer_email || q.customerEmail}>{q.customer_email || q.customerEmail}</div></td>
                        <td className="px-3 py-2 text-gray-600">
                          {invoiceByQuoteId.has(Number(q.id)) && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const inv = invoiceByQuoteId.get(Number(q.id))!;
                                setActiveSection('invoices');
                                openInvoiceEditor(inv);
                              }}
                              className="flex items-center gap-1.5 mb-0.5 group max-w-full min-w-0"
                              title="Open invoice"
                            >
                              <span className="inline-block px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-semibold uppercase tracking-wide shrink-0">Invoice</span>
                              <span className="text-xs font-medium text-gray-900 group-hover:underline truncate">
                                {invoiceByQuoteId.get(Number(q.id))!.invoice_number}
                              </span>
                            </button>
                          )}
                          <div className="truncate" title={q.product_name || q.productName}>{q.product_name || q.productName}</div>
                          {q.color && <div className="text-[11px] text-gray-500 truncate">{q.color}</div>}
                        </td>
                        <td className="px-3 py-2 text-gray-600 text-right whitespace-nowrap">{q.quantity}</td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          <div className="text-gray-900">
                            {q.estimated_price != null ? `$${Number(q.estimated_price).toFixed(2)}` : '—'}
                          </div>
                          {/* "⚠ No payment on file" is wider than this column;
                              let it wrap rather than spill into Status. */}
                          <div className={`text-[11px] leading-tight whitespace-normal ${paidState(q).className}`}>{paidState(q).label}</div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <StatusBadge status={q.status} archiveReason={(q as any).archive_reason} />
                          <div><BlanksBadge status={(q as any).blanks_status} poNumber={(q as any).blanks_po_number} /></div>
                          {quotePaidStage(q) && (() => {
                            const ps = q.production_steps || {};
                            if (ps.delivered) {
                              // 'pickup' | 'delivery' | 'mailed' — the raw tag
                              // read badly ("Delivered · delivery").
                              const how = String(ps.delivered) === 'mailed' ? 'Mailed'
                                : String(ps.delivered) === 'delivery' ? 'Delivered' : 'Picked up';
                              return <div className="text-[10px] text-gray-500">{how}</div>;
                            }
                            const done = PRODUCTION_CHECKLIST.filter(([k]) => ps[k]).length;
                            return done > 0 ? <div className="text-[10px] text-gray-500">Production {done}/{PRODUCTION_CHECKLIST.length}</div> : null;
                          })()}
                        </td>
                        <td className="px-3 py-2 relative whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <button
                            onClick={(e) => toggleRowActionMenu(q.id, e)}
                            className="flex items-center gap-1 text-gray-500 hover:text-gray-700 text-sm"
                          >
                            Actions <ChevronDown className="w-3 h-3" />
                          </button>
                          {openActionMenu === q.id && actionMenuPos && (
                            <div
                              className="fixed z-50 bg-white rounded-xl shadow-xl ring-1 ring-black/5 py-1.5 w-60 overflow-y-auto overscroll-contain text-gray-700"
                              style={actionMenuPos}
                              data-row-action-menu
                            >
                              {(q.status === 'pending' || q.status === 'reviewed' || q.status === 'quoted') && (
                                <button
                                  onClick={() => openPriceModal(q)}
                                  className={`${ROW_ACTION} text-purple-700 font-medium`}
                                >
                                  <DollarSign className="w-3.5 h-3.5" />
                                  {q.status === 'quoted' ? 'Re-Quote' : 'Send Price'}
                                </button>
                              )}
                              {(q.design_url || q.mockup_image_url) && (
                                <>
                                  <button
                                    onClick={() => { setOpenActionMenu(null); sendQuoteToArtLibrary(q); }}
                                    className={`${ROW_ACTION} text-orange-700 font-medium`}
                                  >
                                    <FolderOpen className="w-4 h-4 shrink-0" />
                                    Send to Art Library
                                  </button>
                                  <button
                                    onClick={() => { setOpenActionMenu(null); downloadQuoteGraphic(q); }}
                                    className={ROW_ACTION}
                                  >
                                    <Download className="w-4 h-4 shrink-0 text-gray-400" />
                                    Download artwork
                                  </button>
                                </>
                              )}
                              {quotePaidStage(q) && !invoiceByQuoteId.has(Number(q.id)) && (
                                <button
                                  onClick={() => { setOpenActionMenu(null); convertQuoteToInvoice(q); }}
                                  className={`${ROW_ACTION} text-emerald-700 font-medium`}
                                >
                                  <Receipt className="w-4 h-4 shrink-0" />
                                  Convert to Invoice
                                </button>
                              )}
                              {quotePaidStage(q) && (
                                <button
                                  onClick={() => {
                                    setOpenActionMenu(null);
                                    setPurchasingQuoteId(Number(q.id));
                                    setActiveSection('purchasing');
                                  }}
                                  className={ROW_ACTION}
                                >
                                  <Package className="w-4 h-4 shrink-0 text-gray-400" />
                                  Order blanks (S&amp;S)
                                </button>
                              )}
                              {/* Available at every stage: before the deposit
                                  this is how a DTF job gets priced, and after
                                  it this is how the prints actually get
                                  ordered — sending from the builder ticks
                                  "Gang sheets ordered" on its own. */}
                              <button
                                onClick={() => { setOpenActionMenu(null); navigate(`/admin/gangsheet?fromQuote=${q.id}`); }}
                                className={ROW_ACTION}
                              >
                                <GalleryHorizontal className="w-4 h-4 shrink-0 text-gray-400" />
                                {quotePaidStage(q) ? 'Order gang sheets' : 'Price on Gang Sheet'}
                              </button>
                              <button
                                onClick={() => { setOpenActionMenu(null); navigate(`/admin/order/${q.id}`); }}
                                className={ROW_ACTION}
                              >
                                <Eye className="w-4 h-4 shrink-0 text-gray-400" />
                                Open full detail
                              </button>
                              <button
                                onClick={async () => {
                                  setOpenActionMenu(null);
                                  const archived = Boolean((q as any).archived_at);
                                  const res = await fetch(`/api/quotes/admin/${q.id}/${archived ? 'unarchive' : 'archive'}`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token')}` },
                                  });
                                  if (res.ok) {
                                    toast(archived ? 'Quote restored to the pipeline' : 'Quote moved to the archive');
                                    queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                                    queryClient.invalidateQueries({ queryKey: ['admin', 'archive-analytics'] });
                                  } else {
                                    toast('Could not update the quote', 'error');
                                  }
                                }}
                                className={`${ROW_ACTION} text-amber-700 font-medium`}
                              >
                                <Archive className="w-4 h-4 shrink-0" />
                                {(q as any).archived_at ? 'Restore from archive' : 'Archive'}
                              </button>
                              {/* Every pipeline tab is reachable from the row
                                  (Doc, 2026-09-28): move the job between
                                  stages without opening the detail page.
                                  The full ladder is offered on every row —
                                  see STAGE_LADDER for why it is no longer
                                  split by whether money has landed. */}
                              <div className={MENU_GROUP}>
                                <p className={MENU_HEADING}>Stage</p>
                                {STAGE_LADDER.map(([s, label]) => {
                                  // The current stage stays visible as a marked
                                  // row. Filtering it out left gaps that read
                                  // like missing options (and on a 'ready' job
                                  // made the list look half-empty).
                                  const current = s === q.status;
                                  return current ? (
                                    <div key={s} className={`${ROW_SUB} bg-gray-50 font-medium text-gray-900 cursor-default`}>
                                      <CircleDot className="w-4 h-4 shrink-0 text-emerald-600" />
                                      {label}
                                      <span className="ml-auto text-[10px] uppercase tracking-wide text-gray-400">now</span>
                                    </div>
                                  ) : (
                                    <button
                                      key={s}
                                      onClick={() => { setOpenActionMenu(null); statusMutation.mutate({ id: q.id, status: s }); }}
                                      className={ROW_SUB}
                                    >
                                      <span className="w-4 h-4 shrink-0 flex items-center justify-center">
                                        <span className="w-1.5 h-1.5 rounded-full bg-gray-300" />
                                      </span>
                                      {label}
                                    </button>
                                  );
                                })}
                              </div>
                              {/* Production checklist (Doc, 2026-09-28):
                                  "in production" = blanks ordered, print
                                  ordered, press in progress, pressed —
                                  then balance paid + picked up / mailed. */}
                              {quotePaidStage(q) && (
                                <>
                                  <div className={MENU_GROUP}>
                                    <p className={MENU_HEADING}>
                                      Production
                                      <span className="ml-1 font-normal normal-case tracking-normal text-gray-300">
                                        {PRODUCTION_CHECKLIST.filter(([k]) => (q.production_steps || {})[k]).length}/{PRODUCTION_CHECKLIST.length}
                                      </span>
                                    </p>
                                    {PRODUCTION_CHECKLIST.map(([s, label]) => {
                                      const done = !!(q.production_steps || {})[s];
                                      return (
                                        <button
                                          key={s}
                                          onClick={() => productionStepMutation.mutate({ id: String(q.id), body: { step: s, done: !done } })}
                                          className={ROW_SUB}
                                        >
                                          {/* A box, not a bare check: a gray
                                              check on an unticked step read as
                                              a disabled item rather than an
                                              empty one. */}
                                          <span className={`w-4 h-4 shrink-0 rounded border flex items-center justify-center ${done ? 'bg-emerald-600 border-emerald-600' : 'border-gray-300'}`}>
                                            {done && <Check className="w-3 h-3 text-white" strokeWidth={3} />}
                                          </span>
                                          <span className={done ? 'text-gray-900' : 'text-gray-600'}>{label}</span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                  <div className={MENU_GROUP}>
                                    <p className={MENU_HEADING}>Complete the job</p>
                                    {(q.production_steps || {}).delivered ? (
                                      <div className={`${ROW_SUB} text-gray-500 cursor-default`}>
                                        <Check className="w-4 h-4 shrink-0 text-emerald-600" />
                                        <span className="capitalize">
                                          {String((q.production_steps || {}).delivered) === 'mailed' ? 'Mailed'
                                            : String((q.production_steps || {}).delivered) === 'delivery' ? 'Delivered'
                                            : 'Picked up'}
                                        </span>
                                        <span className="ml-auto text-[10px] uppercase tracking-wide text-gray-400">done</span>
                                      </div>
                                    ) : (
                                      <>
                                        <button
                                          onClick={() => { setOpenActionMenu(null); fulfillMutation.mutate({ id: String(q.id), method: 'pickup' }); }}
                                          className={ROW_SUB}
                                        >
                                          <Home className="w-4 h-4 shrink-0 text-gray-400" />
                                          Picked up at the shop
                                        </button>
                                        {/* Local courier delivery — the
                                            Courier/Delivery Fee path. Without
                                            this the shop had to close a
                                            delivered job as "picked up" or
                                            "mailed", both of which emailed the
                                            customer the wrong story. */}
                                        <button
                                          onClick={() => { setOpenActionMenu(null); fulfillMutation.mutate({ id: String(q.id), method: 'delivery' }); }}
                                          className={ROW_SUB}
                                        >
                                          <Truck className="w-4 h-4 shrink-0 text-gray-400" />
                                          Delivered to customer
                                        </button>
                                        <button
                                          onClick={() => { setOpenActionMenu(null); fulfillMutation.mutate({ id: String(q.id), method: 'ship' }); }}
                                          className={ROW_SUB}
                                        >
                                          <Mail className="w-4 h-4 shrink-0 text-gray-400" />
                                          Mailed / shipped
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </>
                              )}
                              {/* Destructive actions, fenced off at the bottom
                                  and only before money has moved. */}
                              {!quotePaidStage(q) && (
                              <div className={MENU_GROUP}>
                                {q.status !== 'rejected' && (
                                <button
                                  onClick={async () => {
                                    setOpenActionMenu(null);
                                    if (!(await confirmDestructive(`Reject quote from ${q.customer_name || q.customerName || 'this customer'}? They will not be billed.`))) return;
                                    statusMutation.mutate({ id: q.id, status: 'rejected' });
                                  }}
                                  className={`${ROW_ACTION} text-red-600 font-medium hover:bg-red-50`}
                                >
                                  <X className="w-4 h-4 shrink-0" />
                                  Reject
                                </button>
                                )}
                                <button
                                  onClick={async () => {
                                    setOpenActionMenu(null);
                                    if (await confirmDestructive('Delete this quote? This cannot be undone.')) {
                                      deleteQuoteMutation.mutate(String(q.id));
                                    }
                                  }}
                                  className={`${ROW_ACTION} text-red-600 font-medium hover:bg-red-50`}
                                >
                                  <Trash2 className="w-4 h-4 shrink-0" />
                                  Delete
                                </button>
                              </div>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    ); })())}
                    {dashboardRows.length === 0 && !quotesQuery.isLoading && (
                      <tr>
                        <td colSpan={11} className="px-3 py-8 text-center text-gray-400">
                          No quotes found
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
            </div>
          </div>
        )}

        {/* Products Section */}
        {activeSection === 'products' && (
          <div>
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl font-display font-bold text-gray-900">Products</h2>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setActiveSection('categories')}
                  className="flex items-center gap-2 text-gray-600 hover:text-gray-900 hover:bg-gray-100 px-3 py-2 rounded-lg text-sm font-medium transition-colors"
                >
                  <FolderTree className="w-4 h-4" /> Categories
                </button>
                <button
                  onClick={() => setShowAddProduct(true)}
                  className="flex items-center gap-2 bg-gray-900 hover:bg-gray-800 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors"
                >
                  <Plus className="w-4 h-4" /> Add Product
                </button>
              <button
                onClick={() => syncMutation.mutate()}
                disabled={syncMutation.isPending}
                className="flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
              >
                {syncMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <RefreshCw className="w-4 h-4" />
                )}
                Sync Products
              </button>
              </div>
            </div>

            {/* Search */}
            <div className="relative mb-6">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                placeholder="Search products..."
                value={productSearch}
                onChange={(e) => { setProductSearch(e.target.value); setProductPage(1); }}
                className="w-full pl-10 pr-4 py-2.5 rounded-lg border border-gray-300 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none transition"
              />
            </div>

            <div className="bg-white rounded-xl border border-gray-200">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 text-left text-gray-500">
                      <th className="px-4 py-3 font-medium">Product</th>
                      <th className="px-4 py-3 font-medium">Brand</th>
                      <th className="px-4 py-3 font-medium">Category</th>
                      <th className="px-4 py-3 font-medium">Wholesale</th>
                      <th className="px-4 py-3 font-medium">Your Price</th>
                      <th className="px-4 py-3 font-medium w-28">Set Price</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {products.map((p: Product) => {
                      const wholesale = typeof p.base_price === 'number' ? p.base_price : parseFloat(String(p.base_price || '0'));
                      const customPrice = (p as unknown as Record<string, unknown>).custom_price;
                      const hasCustom = customPrice !== null && customPrice !== undefined;
                      return (
                      <tr key={p.id} className="hover:bg-gray-50">
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => setDetailProductId(String(p.id))}
                            className="flex items-center gap-2 text-left hover:text-red-700"
                            title="View colors, sizes, pricing & warehouse stock"
                          >
                            {p.image_url && <img src={String(p.image_url)} alt="" className="h-8 w-8 rounded bg-gray-100 object-contain" />}
                            <span className="text-gray-900 font-medium text-xs underline-offset-2 hover:underline">{p.name}</span>
                          </button>
                        </td>
                        <td className="px-4 py-3 text-gray-600 text-xs">{p.brand}</td>
                        <td className="px-4 py-3 text-gray-600 text-xs">{p.category}</td>
                        <td className="px-4 py-3 text-gray-500 text-xs">{wholesale > 0 ? `$${wholesale.toFixed(2)}` : '—'}</td>
                        <td className="px-4 py-3">
                          {hasCustom ? (
                            <span className="text-green-700 font-semibold text-xs">${Number(customPrice).toFixed(2)}</span>
                          ) : wholesale > 0 ? (
                            // Default "Your Price" to 2x wholesale when no
                            // override exists, so the admin sees the price
                            // customers will actually see on the shop.
                            <span className="text-gray-700 text-xs">
                              ${(wholesale * 2).toFixed(2)}
                              <span className="ml-1 text-gray-400">(default)</span>
                            </span>
                          ) : (
                            <span className="text-gray-400 text-xs">Not set</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            placeholder={wholesale > 0 ? `$${(wholesale * 2).toFixed(2)}` : '$0.00'}
                            defaultValue={hasCustom ? Number(customPrice).toFixed(2) : ''}
                            onBlur={async (e) => {
                              const val = parseFloat(e.target.value);
                              if (!(val > 0)) return; // ignore empty/invalid; no toast — let admin clear & retry
                              try {
                                const res = await fetch(`/api/admin/products/${p.id}/pricing`, {
                                  method: 'PUT',
                                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
                                  body: JSON.stringify({ custom_price: val }),
                                });
                                if (res.ok) {
                                  queryClient.invalidateQueries({ queryKey: ['admin', 'products'] });
                                  toast(`Saved $${val.toFixed(2)} for ${p.name?.slice(0, 40) || 'product'}`);
                                } else {
                                  toast('Price save failed', 'error');
                                }
                              } catch {
                                toast('Network error saving price', 'error');
                              }
                            }}
                            className="w-24 pl-2 pr-1 py-1 rounded border border-gray-200 text-xs focus:border-red-500 focus:outline-none"
                          />
                        </td>
                      </tr>
                      );
                    })}
                    {products.length === 0 && !productsQuery.isLoading && (
                      <tr>
                        <td colSpan={6} className="px-6 py-8 text-center text-gray-400">
                          No products found
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
            </div>

            {/* Pagination */}
            <div className="flex items-center justify-between mt-4">
              <p className="text-sm text-gray-500">
                Showing {products.length} of {productTotal} products (Page {productPage} of {productTotalPages})
              </p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setProductPage(p => Math.max(1, p - 1))}
                  disabled={productPage <= 1}
                  className="px-3 py-1.5 text-sm font-medium border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Previous
                </button>
                <button
                  onClick={() => setProductPage(p => Math.min(productTotalPages, p + 1))}
                  disabled={productPage >= productTotalPages}
                  className="px-3 py-1.5 text-sm font-medium border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Categories Section */}
        {activeSection === 'categories' && (
          <div>
            <h2 className="text-2xl font-display font-bold text-gray-900 mb-6">Categories</h2>

            {/* Add Category Form */}
            <form
              onSubmit={handleAddCategory}
              className="bg-white rounded-xl border border-gray-200 p-6 mb-6"
            >
              <h3 className="font-display font-semibold text-gray-900 mb-4">Add Category</h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Name</label>
                  <input
                    type="text"
                    required
                    value={catName}
                    onChange={(e) => setCatName(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none transition"
                    placeholder="Category name"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Parent</label>
                  <select
                    value={catParent}
                    onChange={(e) => setCatParent(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none transition bg-white"
                  >
                    <option value="">None (top-level)</option>
                    {categories.map((c: Category) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Description</label>
                  <textarea
                    value={catDesc}
                    onChange={(e) => setCatDesc(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none transition resize-none"
                    rows={1}
                    placeholder="Optional description"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={createCatMutation.isPending}
                className="mt-4 flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
              >
                <Plus className="w-4 h-4" />
                {createCatMutation.isPending ? 'Adding...' : 'Add'}
              </button>
            </form>

            {/* Category List */}
            <div className="bg-white rounded-xl border border-gray-200">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 text-left text-gray-500">
                      <th className="px-6 py-3 font-medium">Name</th>
                      <th className="px-6 py-3 font-medium">Parent</th>
                      <th className="px-6 py-3 font-medium">Description</th>
                      <th className="px-6 py-3 font-medium w-20">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {categories.map((c: Category) => (
                      <tr key={c.id} className="hover:bg-gray-50">
                        <td className="px-6 py-3 text-gray-900 font-medium">{c.name}</td>
                        <td className="px-6 py-3 text-gray-600">{c.parentName ?? '--'}</td>
                        <td className="px-6 py-3 text-gray-600">{c.description || '--'}</td>
                        <td className="px-6 py-3">
                          <button
                            onClick={async () => {
                              if (await confirmDestructive(`Delete category "${c.name}"? Products in this category will keep the category text but it will no longer appear in the list.`)) {
                                deleteCatMutation.mutate(c.id);
                              }
                            }}
                            disabled={deleteCatMutation.isPending}
                            className="text-red-600 hover:text-red-700 transition-colors"
                            title="Delete category"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                    {categories.length === 0 && !categoriesQuery.isLoading && (
                      <tr>
                        <td colSpan={4} className="px-6 py-8 text-center text-gray-400">
                          No categories yet
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
            </div>
          </div>
        )}

        {/* Customer Designs Section */}
        {activeSection === 'designs' && (
          <div>
            <h2 className="text-2xl font-display font-bold text-gray-900 mb-6">Customer Designs</h2>

            {/* Search */}
            <div className="relative mb-6">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                placeholder="Search by customer name or design name..."
                value={designSearch}
                onChange={(e) => setDesignSearch(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 rounded-lg border border-gray-300 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none transition"
              />
            </div>

            {designsQuery.isLoading ? (
              <div className="flex justify-center py-12">
                <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
              </div>
            ) : designs.length === 0 ? (
              <div className="bg-white rounded-xl border border-gray-200 p-12 text-center text-gray-400">
                No designs found
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 gap-6">
                {designs.map((d: CustomerDesign) => (
                  <div key={d.id} className="bg-white rounded-xl border border-gray-200 overflow-hidden">
                    <div className="aspect-square bg-gray-50 relative overflow-hidden">
                      {/* Graphics-only thumbnail — renders elements client-side
                          if no hosted graphic URL is available. Never shows
                          a product backdrop. */}
                      <DesignThumbnail design={d} alt={d.name} />
                      <div className="absolute top-1 right-1 flex gap-1">
                        {Array.isArray(d.elements) && d.elements.length > 0 && (() => {
                          // Group by side so the admin can see which sides have artwork.
                          // Legacy elements with no `side` are treated as 'front'.
                          const sides = new Set(
                            (d.elements as { side?: string }[]).map((e) => e?.side || 'front'),
                          );
                          const chip = (label: string) => (
                            <div key={label} className="bg-orange-500 text-white text-[8px] font-bold px-1.5 py-0.5 rounded">
                              {label}
                            </div>
                          );
                          return (
                            <>
                              {sides.has('front') && chip('FRONT')}
                              {sides.has('back') && chip('BACK')}
                              {sides.has('sleeve') && chip('SLEEVE')}
                            </>
                          );
                        })()}
                        {d.source === 'quote' && (
                          <div className="bg-blue-600 text-white text-[8px] font-bold px-1.5 py-0.5 rounded">FROM QUOTE</div>
                        )}
                        {d.source === 'mockup' && (
                          <div className="bg-purple-600 text-white text-[8px] font-bold px-1.5 py-0.5 rounded">MOCKUP</div>
                        )}
                      </div>
                    </div>
                    <div className="p-4">
                      <h3 className="font-semibold text-gray-900 mb-1">{d.name}</h3>
                      <p className="text-sm text-gray-600">{d.user_name}</p>
                      <p className="text-sm text-gray-400">{d.user_email}</p>
                      {d.product_name && (
                        <p className="text-sm text-gray-500 mt-1">Product: {d.product_name}</p>
                      )}
                      <p className="text-xs text-gray-400 mt-2">
                        {new Date(d.created_at).toLocaleDateString()}
                      </p>
                      <div className="flex flex-wrap gap-2 mt-3">
                        {d.mockup_url && (
                          <a
                            href={d.mockup_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-700 bg-red-50 px-3 py-1.5 rounded-lg transition-colors"
                          >
                            <ExternalLink className="w-3 h-3" />
                            View Mockup
                          </a>
                        )}
                        {d.print_url && (
                          <a
                            href={d.print_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-1.5 text-xs font-medium text-gray-600 hover:text-gray-700 bg-gray-100 px-3 py-1.5 rounded-lg transition-colors"
                          >
                            <Download className="w-3 h-3" />
                            Download Print File
                          </a>
                        )}
                        {d.source === 'design' && (
                          <Link
                            to={`/design?product=${d.product_ss_id || ''}`}
                            state={{
                              loadDesign: true,
                              designId: d.source_id,
                              designName: d.name,
                              elements: d.elements || [],
                              productImage: d.product_image,
                              colorIndex: d.color_index || 0,
                              // Pass the saved canvas size so DesignStudioPage
                              // hydrates with the same W × H — without these
                              // it falls back to 12 × 12 and percentage-based
                              // text positions render at wrong screen coords.
                              canvasInches: d.canvas_inches != null ? Number(d.canvas_inches) : undefined,
                              canvasInchesH: d.canvas_inches_h != null ? Number(d.canvas_inches_h) : undefined,
                              backTo: '/admin?section=designs',
                            }}
                            className="flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700 bg-blue-50 px-3 py-1.5 rounded-lg transition-colors"
                          >
                            <Eye className="w-3 h-3" />
                            Open in Studio
                          </Link>
                        )}
                        {d.source === 'quote' && (
                          <button
                            onClick={() => { setActiveSection('quotes'); setHighlightedQuoteId(String(d.source_id)); }}
                            className="flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700 bg-blue-50 px-3 py-1.5 rounded-lg transition-colors"
                          >
                            <FileText className="w-3 h-3" />
                            Open Quote
                          </button>
                        )}
                        {/* Fix in Art Library — pre-loads this image into the
                            workspace so admin can vectorize / remove BG / etc.
                            and (for quote uploads) save back to the quote. */}
                        {(d.print_url || d.mockup_url) && (
                          <button
                            onClick={() => {
                              const img = d.print_url || d.mockup_url || '';
                              setArtLibraryImage(img);
                              setArtLibraryTarget(
                                d.source === 'quote'
                                  ? { type: 'quote', id: d.source_id, label: `Quote #${d.source_id}` }
                                  : null,
                              );
                              setActiveSection('workspace');
                            }}
                            className="flex items-center gap-1.5 text-xs font-medium text-orange-700 hover:text-orange-800 bg-orange-50 px-3 py-1.5 rounded-lg transition-colors"
                          >
                            <Sparkles className="w-3 h-3" />
                            Fix in Art Library
                          </button>
                        )}
                        {Array.isArray(d.elements) && d.elements.length > 0 && (
                          <button
                            onClick={async () => {
                              const els = d.elements as { id: string; type: string; x: number; y: number; width: number; content: string; fontSize?: number; color?: string; fontFamily?: string; rotation?: number; textAlign?: string }[];
                              const canvas = document.createElement('canvas');
                              canvas.width = 3000;
                              canvas.height = 3000;
                              const ctx = canvas.getContext('2d');
                              if (!ctx) return;
                              ctx.clearRect(0, 0, 3000, 3000);
                              for (const el of els) {
                                const x = (el.x / 100) * 3000;
                                const y = (el.y / 100) * 3000;
                                const w = (el.width / 100) * 3000;
                                if (el.type === 'image') {
                                  try {
                                    const img = document.createElement('img');
                                    img.crossOrigin = 'anonymous';
                                    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(); img.src = el.content; });
                                    const aspect = img.naturalHeight / img.naturalWidth;
                                    ctx.drawImage(img, x, y, w, w * aspect);
                                  } catch { /* skip */ }
                                } else {
                                  const fontSize = ((el.fontSize ?? 24) * 3000) / 800;
                                  ctx.save();
                                  if (el.rotation) { ctx.translate(x + w / 2, y + fontSize / 2); ctx.rotate((el.rotation * Math.PI) / 180); ctx.translate(-(x + w / 2), -(y + fontSize / 2)); }
                                  ctx.font = `bold ${fontSize}px ${el.fontFamily ?? 'Inter'}`;
                                  ctx.fillStyle = el.color ?? '#000000';
                                  ctx.textAlign = (el.textAlign as CanvasTextAlign) ?? 'center';
                                  ctx.fillText(el.content, el.textAlign === 'left' ? x : x + w / 2, y + fontSize);
                                  ctx.restore();
                                }
                              }
                              const link = document.createElement('a');
                              link.download = `${d.name || 'design'}-print-ready.png`;
                              link.href = canvas.toDataURL('image/png');
                              link.click();
                            }}
                            className="flex items-center gap-1.5 text-xs font-medium text-purple-600 hover:text-purple-700 bg-purple-50 px-3 py-1.5 rounded-lg transition-colors"
                          >
                            <Download className="w-3 h-3" />
                            Design Only
                          </button>
                        )}
                        {d.source === 'design' && (
                          <button
                            onClick={() => { setReassignDesign({ id: d.source_id, currentOwner: d.user_name || d.user_email || '—' }); setReassignEmail(''); }}
                            className="flex items-center gap-1.5 text-xs font-medium text-amber-700 hover:text-amber-800 bg-amber-50 px-3 py-1.5 rounded-lg transition-colors"
                          >
                            <Users className="w-3 h-3" />
                            Reassign
                          </button>
                        )}
                        {d.source === 'design' && (
                          <button
                            onClick={async () => {
                              if (await confirmDestructive('Delete this design? This cannot be undone.')) {
                                deleteDesignMutation.mutate(String(d.source_id));
                              }
                            }}
                            className="flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-700 bg-red-50 px-3 py-1.5 rounded-lg transition-colors"
                          >
                            <Trash2 className="w-3 h-3" />
                            Delete
                          </button>
                        )}
                        {d.source === 'quote' && (
                          <button
                            onClick={async () => {
                              if (!(await confirmDestructive(`Remove the artwork from Quote #${d.source_id}? The quote itself stays — just the customer-uploaded graphic gets unattached.`))) return;
                              try {
                                const res = await fetch(`/api/quotes/admin/${d.source_id}/artwork`, {
                                  method: 'DELETE',
                                  headers: { Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
                                });
                                if (!res.ok) { toast('Remove failed', 'error'); return; }
                                toast('Artwork removed from quote');
                                queryClient.invalidateQueries({ queryKey: ['admin', 'customer-designs'] });
                                queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                              } catch {
                                toast('Network error', 'error');
                              }
                            }}
                            className="flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-700 bg-red-50 px-3 py-1.5 rounded-lg transition-colors"
                          >
                            <Trash2 className="w-3 h-3" />
                            Delete
                          </button>
                        )}
                        {d.source === 'mockup' && (
                          <button
                            onClick={async () => {
                              if (!(await confirmDestructive('Delete this mockup record? This removes the row from the mockups table.'))) return;
                              try {
                                const res = await fetch(`/api/admin/mockups/${d.source_id}`, {
                                  method: 'DELETE',
                                  headers: { Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
                                });
                                if (!res.ok) { toast('Delete failed', 'error'); return; }
                                toast('Mockup deleted');
                                queryClient.invalidateQueries({ queryKey: ['admin', 'customer-designs'] });
                                queryClient.invalidateQueries({ queryKey: ['mockups'] });
                              } catch {
                                toast('Network error', 'error');
                              }
                            }}
                            className="flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-700 bg-red-50 px-3 py-1.5 rounded-lg transition-colors"
                          >
                            <Trash2 className="w-3 h-3" />
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Customers Section */}
        {activeSection === 'customers' && (
          <div>
            <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
              <h2 className="text-lg md:text-xl font-display font-bold text-gray-900">Customers</h2>
              <div className="flex gap-2">
                <button
                  onClick={() => setCsvImportOpen(true)}
                  className="flex items-center gap-1 border border-gray-300 hover:bg-gray-50 text-gray-700 px-3 py-1.5 rounded-lg text-xs font-medium transition"
                >
                  <Upload className="w-3.5 h-3.5" /> Import CSV
                </button>
                <button
                  onClick={() => { setCustomerForm({ name: '', email: '', phone: '', address_street: '', address_city: '', address_state: '', address_zip: '' }); setEditingCustomerId(null); setShowCustomerForm(true); }}
                  className="flex items-center gap-1 bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded-lg text-xs font-medium transition"
                >
                  <Plus className="w-3.5 h-3.5" /> Add
                </button>
              </div>
            </div>

            {/* Search */}
            <div className="relative mb-3">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                placeholder="Search by name or email..."
                value={customerSearch}
                onChange={(e) => setCustomerSearch(e.target.value)}
                className="w-full pl-10 pr-4 py-2 rounded-lg border border-gray-300 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none transition"
              />
            </div>

            {/* Filters */}
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <div className="flex rounded-lg border border-gray-300 overflow-hidden">
                {([['all', 'All'], ['buying', 'Buying'], ['non-buying', 'Non-buying']] as const).map(([v, label]) => (
                  <button
                    key={v}
                    onClick={() => setCustomerTypeFilter(v)}
                    className={`px-3 py-1.5 text-xs font-medium transition ${
                      customerTypeFilter === v ? 'bg-gray-900 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <select
                value={customerKindFilter}
                onChange={(e) => setCustomerKindFilter(e.target.value as typeof customerKindFilter)}
                className="rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs text-gray-700 bg-white"
              >
                <option value="all">Accounts + guests</option>
                <option value="accounts">Accounts only</option>
                <option value="guests">Guests only</option>
              </select>
              <span className="text-xs text-gray-400 ml-1">
                {customersView.length} of {customers.length}
              </span>
            </div>

            {/* Bulk actions — appears once anything is checked */}
            {checkedCustomerIds.size > 0 && (
              <div className="flex items-center gap-3 mb-3 px-3 py-2 rounded-lg bg-red-50 border border-red-200">
                <span className="text-sm font-semibold text-red-800">
                  {checkedCustomerIds.size} selected
                </span>
                <button
                  disabled={bulkDeleting}
                  onClick={async () => {
                    const n = checkedCustomerIds.size;
                    if (!(await confirmDestructive(`Delete ${n} customer${n === 1 ? '' : 's'}? Their quotes and designs will be unlinked. This cannot be undone.`))) return;
                    setBulkDeleting(true);
                    try {
                      const res = await fetch('/api/admin/customers/bulk-delete', {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}`,
                        },
                        body: JSON.stringify({ ids: [...checkedCustomerIds].map(Number) }),
                      });
                      const body = await res.json().catch(() => ({}));
                      if (!res.ok) { toast(body.error || 'Bulk delete failed', 'error'); return; }
                      toast(`Deleted ${body.deleted} customer${body.deleted === 1 ? '' : 's'}`);
                      setCheckedCustomerIds(new Set());
                      queryClient.invalidateQueries({ queryKey: ['admin', 'customers'] });
                    } catch {
                      toast('Network error deleting customers', 'error');
                    } finally {
                      setBulkDeleting(false);
                    }
                  }}
                  className="flex items-center gap-1 bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded-lg text-xs font-medium transition disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" /> {bulkDeleting ? 'Deleting…' : 'Delete selected'}
                </button>
                <button
                  onClick={() => setCheckedCustomerIds(new Set())}
                  className="text-xs text-gray-500 hover:text-gray-800"
                >
                  Clear selection
                </button>
              </div>
            )}

            <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 text-left text-gray-500 text-xs">
                      <th className="px-3 py-2 w-8">
                        <input
                          type="checkbox"
                          aria-label="Select all"
                          checked={(() => {
                            const selectable = customersView.filter((c: Customer) => !String(c.id).startsWith('guest:'));
                            return selectable.length > 0 && selectable.every((c: Customer) => checkedCustomerIds.has(String(c.id)));
                          })()}
                          onChange={(e) => {
                            const selectable = customersView
                              .filter((c: Customer) => !String(c.id).startsWith('guest:'))
                              .map((c: Customer) => String(c.id));
                            setCheckedCustomerIds(e.target.checked ? new Set(selectable) : new Set());
                          }}
                        />
                      </th>
                      <CustomerSortTh label="Name" k="name" sort={customerSort} onSort={toggleCustomerSort} />
                      <CustomerSortTh label="Email" k="email" sort={customerSort} onSort={toggleCustomerSort} />
                      <th className="px-3 py-2 font-medium whitespace-nowrap">Phone</th>
                      <CustomerSortTh label="Type" k="type" sort={customerSort} onSort={toggleCustomerSort} />
                      <CustomerSortTh label="Spent" k="spent" sort={customerSort} onSort={toggleCustomerSort} align="right" />
                      <CustomerSortTh label="Designs" k="designs" sort={customerSort} onSort={toggleCustomerSort} align="right" />
                      <CustomerSortTh label="Quotes" k="quotes" sort={customerSort} onSort={toggleCustomerSort} align="right" />
                      <CustomerSortTh label="Studio" k="studio" sort={customerSort} onSort={toggleCustomerSort} align="right" title="Design studio opens (first-party tracking)" />
                      <CustomerSortTh label="Last Active" k="last_active" sort={customerSort} onSort={toggleCustomerSort} />
                      <CustomerSortTh label="Joined" k="joined" sort={customerSort} onSort={toggleCustomerSort} />
                      <th className="px-3 py-2 font-medium whitespace-nowrap">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {customersView.map((c: Customer) => (
                      <tr key={c.id} className="hover:bg-gray-50">
                        <td className="px-3 py-2 w-8">
                          {!String(c.id).startsWith('guest:') && (
                            <input
                              type="checkbox"
                              aria-label={`Select ${c.name || c.email}`}
                              checked={checkedCustomerIds.has(String(c.id))}
                              onChange={(e) => {
                                setCheckedCustomerIds((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.add(String(c.id));
                                  else next.delete(String(c.id));
                                  return next;
                                });
                              }}
                            />
                          )}
                        </td>
                        <td className="px-3 py-2 text-gray-900 font-medium">
                          <Link to={`/admin/customers/${c.id}`} className="block max-w-[160px] truncate hover:text-orange-600 hover:underline" title={c.name}>{c.name}</Link>
                        </td>
                        <td className="px-3 py-2 text-gray-600"><div className="max-w-[200px] truncate" title={c.email}>{c.email}</div></td>
                        <td className="px-3 py-2 text-gray-600 whitespace-nowrap">{c.phone || '--'}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {c.buying ? (
                            <span className="inline-block rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-bold text-green-700">Buying</span>
                          ) : (
                            <span className="inline-block rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-500">Non-buying</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-gray-600 text-right whitespace-nowrap">
                          {c.paid_cents > 0 ? `$${(c.paid_cents / 100).toFixed(2)}` : '--'}
                        </td>
                        <td className="px-3 py-2 text-gray-600 text-right whitespace-nowrap">{c.design_count}</td>
                        <td className="px-3 py-2 text-gray-600 text-right whitespace-nowrap">{c.quote_count}</td>
                        <td className="px-3 py-2 text-gray-600 text-right whitespace-nowrap">
                          {c.activity?.design_studio_open || 0}
                        </td>
                        <td className="px-3 py-2 text-gray-600 whitespace-nowrap">
                          {c.last_active ? new Date(c.last_active).toLocaleDateString() : '--'}
                        </td>
                        <td className="px-3 py-2 text-gray-600 whitespace-nowrap">
                          {new Date(c.created_at).toLocaleDateString()}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="flex items-center gap-1">
                            <Link
                              title="Open customer page"
                              to={`/admin/customers/${c.id}`}
                              className="p-1.5 text-red-600 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                            >
                              <Eye className="w-4 h-4" />
                            </Link>
                            <button
                              title="Edit"
                              onClick={() => {
                                setCustomerForm({
                                  name: c.name || '',
                                  email: (c.email || '').replace(/^mailto:/i, '').trim(),
                                  phone: c.phone || '',
                                  address_street: c.address_street || '',
                                  address_city: c.address_city || '',
                                  address_state: c.address_state || '',
                                  address_zip: c.address_zip || '',
                                });
                                setEditingCustomerId(c.id);
                                setShowCustomerForm(true);
                              }}
                              className="p-1.5 text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded transition-colors"
                            >
                              <PenSquare className="w-4 h-4" />
                            </button>
                            <button
                              title="Delete"
                              onClick={async () => {
                                if (!(await confirmDestructive(`Delete ${c.name || 'this customer'}? Their quotes and designs will be unlinked. This cannot be undone.`))) return;
                                try {
                                  const res = await fetch(`/api/admin/customers/${c.id}`, {
                                    method: 'DELETE',
                                    headers: { Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
                                  });
                                  if (!res.ok) {
                                    const body = await res.json().catch(() => ({}));
                                    toast(body.error || 'Failed to delete customer', 'error');
                                    return;
                                  }
                                  toast('Customer deleted');
                                  queryClient.invalidateQueries({ queryKey: ['admin', 'customers'] });
                                } catch {
                                  toast('Network error deleting customer', 'error');
                                }
                              }}
                              className="p-1.5 text-red-600 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {customersView.length === 0 && !customersQuery.isLoading && (
                      <tr>
                        <td colSpan={12} className="px-3 py-8 text-center text-gray-400">
                          No customers found
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
            </div>

            {/* Customer Detail Modal */}
            {selectedCustomerId && (
              <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[85vh] overflow-y-auto">
                  <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between rounded-t-2xl">
                    <h3 className="font-display font-semibold text-gray-900">Customer Details</h3>
                    <button
                      onClick={() => setSelectedCustomerId(null)}
                      className="text-gray-400 hover:text-gray-600 transition-colors"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  {customerDetailQuery.isLoading ? (
                    <div className="flex justify-center py-12">
                      <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
                    </div>
                  ) : customerDetail ? (
                    <div className="p-6 space-y-6">
                      {/* Customer Info */}
                      <div className="flex items-start justify-between">
                        <div>
                          <h4 className="text-lg font-semibold text-gray-900">{customerDetail.name}</h4>
                          <p className="text-sm text-gray-500">{customerDetail.email}</p>
                          {customerDetail.phone && <p className="text-sm text-gray-500">{customerDetail.phone}</p>}
                          {(customerDetail.address_street || customerDetail.address_city) && (
                            <p className="text-sm text-gray-500 mt-1">
                              {[customerDetail.address_street, customerDetail.address_city, customerDetail.address_state, customerDetail.address_zip].filter(Boolean).join(', ')}
                            </p>
                          )}
                          <p className="text-xs text-gray-400 mt-1">
                            Joined {new Date(customerDetail.created_at).toLocaleDateString()}
                          </p>
                        </div>
                        <button
                          onClick={() => {
                            setCustomerForm({
                              name: customerDetail.name || '',
                              email: (customerDetail.email || '').replace(/^mailto:/i, '').trim(),
                              phone: customerDetail.phone || '',
                              address_street: customerDetail.address_street || '',
                              address_city: customerDetail.address_city || '',
                              address_state: customerDetail.address_state || '',
                              address_zip: customerDetail.address_zip || '',
                            });
                            setEditingCustomerId(customerDetail.id);
                            setShowCustomerForm(true);
                          }}
                          className="flex items-center gap-1.5 text-xs font-medium text-gray-600 hover:text-gray-700 bg-gray-100 px-3 py-1.5 rounded-lg transition-colors"
                        >
                          Edit
                        </button>
                      </div>

                      {/* Saved Designs */}
                      <div>
                        <h4 className="font-medium text-gray-900 mb-3">
                          Saved Designs ({customerDetail.designs.length})
                        </h4>
                        {customerDetail.designs.length === 0 ? (
                          <p className="text-sm text-gray-400">No designs yet</p>
                        ) : (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                            {customerDetail.designs.map((d) => (
                              <div key={d.id} className="border border-gray-200 rounded-lg overflow-hidden">
                                <div className="aspect-video bg-gray-100">
                                  {d.mockup_url ? (
                                    <img
                                      src={d.mockup_url}
                                      alt={d.name}
                                      className="w-full h-full object-cover"
                                      onError={(e) => {
                                        (e.target as HTMLImageElement).style.display = 'none';
                                      }}
                                    />
                                  ) : (
                                    <div className="w-full h-full flex items-center justify-center">
                                      <Palette className="w-6 h-6 text-gray-300" />
                                    </div>
                                  )}
                                </div>
                                <div className="p-2">
                                  <p className="text-xs font-medium text-gray-900 truncate">{d.name}</p>
                                  <p className="text-xs text-gray-400">
                                    {new Date(d.created_at).toLocaleDateString()}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Private Asset Library — admin uploads graphics visible only to this customer */}
                      <CustomerAssetsPanel customerId={String(customerDetail.id)} />

                      {/* Quote History */}
                      <div>
                        <h4 className="font-medium text-gray-900 mb-3">
                          Quote History ({customerDetail.quotes.length})
                        </h4>
                        {customerDetail.quotes.length === 0 ? (
                          <p className="text-sm text-gray-400">No quotes yet</p>
                        ) : (
                          <div className="border border-gray-200 rounded-lg overflow-hidden">
                            <table className="w-full text-sm">
                              <thead>
                                <tr className="bg-gray-50 text-left text-gray-500">
                                  <th className="px-4 py-2 font-medium">Product</th>
                                  <th className="px-4 py-2 font-medium">Qty</th>
                                  <th className="px-4 py-2 font-medium">Price</th>
                                  <th className="px-4 py-2 font-medium">Status</th>
                                  <th className="px-4 py-2 font-medium">Date</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-gray-100">
                                {customerDetail.quotes.map((q) => (
                                  <tr key={q.id}>
                                    <td className="px-4 py-2 text-gray-900">{q.product_name}</td>
                                    <td className="px-4 py-2 text-gray-600">{q.quantity}</td>
                                    <td className="px-4 py-2 text-gray-600">
                                      {q.estimated_price != null
                                        ? `$${Number(q.estimated_price).toFixed(2)}`
                                        : '--'}
                                    </td>
                                    <td className="px-4 py-2">
                                      <StatusBadge status={q.status} archiveReason={(q as any).archive_reason} />
                                    </td>
                                    <td className="px-4 py-2 text-gray-400">
                                      {new Date(q.created_at).toLocaleDateString()}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>

                      {/* Invoice History — added for Customer 360°. Joined by
                          email since invoices are not FK'd to users. */}
                      <div>
                        <div className="flex items-center justify-between mb-3">
                          <h4 className="font-medium text-gray-900">
                            Invoices ({customerDetail.invoices.length})
                          </h4>
                          {customerDetail.totals && (customerDetail.totals.lifetime_paid > 0 || customerDetail.totals.outstanding_balance > 0) && (
                            <div className="flex gap-3 text-xs">
                              <span className="text-green-700">
                                Paid: <strong>${customerDetail.totals.lifetime_paid.toFixed(2)}</strong>
                              </span>
                              {customerDetail.totals.outstanding_balance > 0 && (
                                <span className="text-orange-600">
                                  Open: <strong>${customerDetail.totals.outstanding_balance.toFixed(2)}</strong>
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        {customerDetail.invoices.length === 0 ? (
                          <p className="text-sm text-gray-400">No invoices yet</p>
                        ) : (
                          <div className="border border-gray-200 rounded-lg overflow-hidden">
                            <table className="w-full text-sm">
                              <thead>
                                <tr className="bg-gray-50 text-left text-gray-500">
                                  <th className="px-4 py-2 font-medium">Invoice</th>
                                  <th className="px-4 py-2 font-medium">Total</th>
                                  <th className="px-4 py-2 font-medium">Paid</th>
                                  <th className="px-4 py-2 font-medium">Status</th>
                                  <th className="px-4 py-2 font-medium">Date</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-gray-100">
                                {customerDetail.invoices.map((inv) => (
                                  <tr key={inv.id}>
                                    <td className="px-4 py-2 text-gray-900 font-mono text-xs">
                                      {inv.invoice_number}
                                      {orderNumber(inv.quote_id) && <div className="text-gray-500">{orderNumber(inv.quote_id)}</div>}
                                    </td>
                                    <td className="px-4 py-2 text-gray-600">${Number(inv.total).toFixed(2)}</td>
                                    <td className="px-4 py-2 text-gray-600">${Number(inv.amount_paid).toFixed(2)}</td>
                                    <td className="px-4 py-2">
                                      <StatusBadge status={inv.status} />
                                    </td>
                                    <td className="px-4 py-2 text-gray-400">
                                      {new Date(inv.created_at).toLocaleDateString()}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="p-6 text-center text-gray-400">Customer not found</div>
                  )}
                </div>
              </div>
            )}

            {/* Add / Edit Customer Modal */}
            {showCustomerForm && (
              <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                <div className="bg-white rounded-2xl max-w-md w-full">
                  <div className="border-b border-gray-200 px-6 py-4 flex items-center justify-between">
                    <h3 className="font-display font-semibold text-gray-900">{editingCustomerId ? 'Edit Customer' : 'Add Customer'}</h3>
                    <button onClick={() => setShowCustomerForm(false)} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
                  </div>
                  <form
                    className="p-6 space-y-4"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!customerForm.name || !customerForm.email) return;
                      setSavingCustomer(true);
                      try {
                        const url = editingCustomerId ? `/api/admin/customers/${editingCustomerId}` : '/api/admin/customers';
                        const method = editingCustomerId ? 'PUT' : 'POST';
                        const r = await fetch(url, {
                          method,
                          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
                          // Strip "mailto:" paste artifacts so the browser
                          // email validator and the server both get a clean address.
                          body: JSON.stringify({ ...customerForm, email: customerForm.email.replace(/^mailto:/i, '').trim() }),
                        });
                        if (r.ok) {
                          queryClient.invalidateQueries({ queryKey: ['admin', 'customers'] });
                          setShowCustomerForm(false);
                        } else {
                          const d = await r.json();
                          alert(d.error || 'Failed');
                        }
                      } finally {
                        setSavingCustomer(false);
                      }
                    }}
                  >
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Name *</label>
                      <input type="text" required value={customerForm.name} onChange={e => setCustomerForm(p => ({ ...p, name: e.target.value }))} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Email *</label>
                      <input type="email" required value={customerForm.email} onChange={e => setCustomerForm(p => ({ ...p, email: e.target.value }))} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Phone</label>
                      <input type="tel" value={customerForm.phone} onChange={e => setCustomerForm(p => ({ ...p, phone: e.target.value }))} placeholder="(470) 622-1392" className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Street Address <span className="text-[10px] text-gray-400 font-normal">(start typing for Google suggestions)</span></label>
                      <AddressAutocompleteInput
                        value={customerForm.address_street}
                        onChange={(v) => setCustomerForm(p => ({ ...p, address_street: v }))}
                        onResolved={(a) => setCustomerForm(p => ({ ...p, address_street: a.line1, address_city: a.city, address_state: a.state, address_zip: a.zip }))}
                        placeholder="123 Main St"
                        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">City</label>
                        <input type="text" value={customerForm.address_city} onChange={e => setCustomerForm(p => ({ ...p, address_city: e.target.value }))} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none" />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">State</label>
                        <input type="text" value={customerForm.address_state} onChange={e => setCustomerForm(p => ({ ...p, address_state: e.target.value }))} placeholder="GA" maxLength={2} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none" />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">ZIP</label>
                        <input type="text" value={customerForm.address_zip} onChange={e => setCustomerForm(p => ({ ...p, address_zip: e.target.value }))} placeholder="30290" className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none" />
                      </div>
                    </div>
                    <AddressVerify
                      line1={customerForm.address_street} city={customerForm.address_city} state={customerForm.address_state} zip={customerForm.address_zip}
                      onApply={(a) => setCustomerForm(p => ({ ...p, address_street: a.line1, address_city: a.city, address_state: a.state, address_zip: a.zip }))}
                    />
                    <button
                      type="submit"
                      disabled={savingCustomer || !customerForm.name || !customerForm.email}
                      className="w-full bg-red-600 hover:bg-red-700 text-white py-2.5 rounded-lg text-sm font-semibold transition disabled:opacity-50"
                    >
                      {savingCustomer ? 'Saving...' : editingCustomerId ? 'Update Customer' : 'Add Customer'}
                    </button>
                  </form>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Orders Section */}
        {activeSection === 'orders' && (
          <div>
            <h2 className="text-xl md:text-2xl font-display font-bold text-gray-900 mb-4 md:mb-6">Orders</h2>

            {/* Search + Sort */}
            <div className="flex flex-col sm:flex-row gap-2 mb-3">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  type="search"
                  placeholder="Search customer, email, product..."
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  className="w-full pl-10 pr-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                  style={{ fontSize: '16px' }}
                />
              </div>
              <select
                value={orderSort}
                onChange={(e) => setOrderSort(e.target.value as 'newest' | 'date_needed')}
                className="border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                style={{ fontSize: '16px' }}
              >
                <option value="newest">Newest first</option>
                <option value="date_needed">Date needed (urgent first)</option>
              </select>
            </div>

            {/* Filter Tabs */}
            <div className="flex gap-1 mb-4 md:mb-6 bg-gray-100 rounded-lg p-1 w-full md:w-fit overflow-x-auto">
              {(['all', 'accepted', 'completed'] as OrderFilter[]).map((f) => (
                <button
                  key={f}
                  onClick={() => setOrderFilter(f)}
                  className={`px-3 md:px-4 py-1.5 rounded-md text-sm font-medium capitalize transition-colors whitespace-nowrap flex-shrink-0 ${
                    orderFilter === f
                      ? 'bg-white text-gray-900 shadow-sm'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>

            {/* Mobile card view */}
            <div className="lg:hidden space-y-3">
              {ordersQuery.isLoading ? (
                <div className="text-center py-12 text-gray-400"><Loader2 className="w-6 h-6 animate-spin mx-auto" /></div>
              ) : orders.length === 0 ? (
                <div className="text-center py-12 text-gray-400 bg-white rounded-xl border border-gray-200">No orders found</div>
              ) : orders.map((o: Order) => {
                const total = o.estimated_price != null ? Number(o.estimated_price) : 0;
                // Only count the deposit as "paid" once accepted_at is set
                // (the Stripe webhook flips that on deposit success). Same
                // for the balance and balance_paid_at.
                const depositRequired = o.deposit_amount != null ? Number(o.deposit_amount) : 0;
                const paid = o.balance_paid_at ? total : (o.accepted_at ? depositRequired : 0);
                const balance = total - paid;
                const needed = o.date_needed ? new Date(o.date_needed) : null;
                const daysUntil = needed ? Math.ceil((needed.getTime() - Date.now()) / (1000 * 60 * 60 * 24)) : null;
                const isRush = daysUntil !== null && daysUntil <= 7;
                return (
                  <div
                    key={o.id}
                    onClick={() => setDetailQuote(o)}
                    className={`bg-white rounded-xl border p-4 space-y-3 cursor-pointer active:bg-gray-50 ${isRush ? 'border-orange-300 ring-1 ring-orange-200' : 'border-gray-200'}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-gray-900">#{String(o.id)}</span>
                          <span className="text-xs text-gray-400">{new Date(o.created_at).toLocaleDateString()}</span>
                        </div>
                        <p className="font-semibold text-gray-900 truncate">{o.customer_name}</p>
                        <a href={`mailto:${o.customer_email}`} className="text-xs text-blue-600 truncate block">{o.customer_email}</a>
                        {o.customer_phone && (
                          <a href={`tel:${o.customer_phone}`} className="text-xs text-blue-600 block">{o.customer_phone}</a>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1 flex-shrink-0">
                        <StatusBadge status={o.status} />
                        <BlanksBadge status={(o as any).blanks_status} poNumber={(o as any).blanks_po_number} />
                        {isRush && (
                          <span className="text-[10px] font-bold text-white bg-orange-500 px-2 py-0.5 rounded-full">
                            {daysUntil !== null && daysUntil < 0 ? 'OVERDUE' : daysUntil === 0 ? 'TODAY' : `${daysUntil}d`}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="text-sm text-gray-700">
                      <span className="font-medium">{o.quantity}×</span> {o.product_name}
                    </div>
                    {needed && (
                      <div className="text-xs text-gray-600">
                        <span className="font-medium">Needed:</span> {needed.toLocaleDateString()}
                      </div>
                    )}
                    {o.notes && (
                      <div className="text-xs text-gray-600 bg-yellow-50 border border-yellow-200 rounded px-2 py-1 line-clamp-2">
                        <span className="font-medium">Note:</span> {o.notes}
                      </div>
                    )}
                    {o.admin_notes && (
                      <div className="text-xs text-gray-700 bg-blue-50 border border-blue-200 rounded px-2 py-1 line-clamp-2">
                        <span className="font-medium">Internal:</span> {o.admin_notes}
                      </div>
                    )}
                    <div className="grid grid-cols-3 gap-2 text-xs pt-2 border-t border-gray-100">
                      <div>
                        <p className="text-gray-400">Total</p>
                        <p className="font-semibold text-gray-900">${total.toFixed(2)}</p>
                      </div>
                      <div>
                        <p className="text-gray-400">Paid</p>
                        <p className="font-semibold text-green-600">${paid.toFixed(2)}</p>
                      </div>
                      <div>
                        <p className="text-gray-400">Balance</p>
                        <p className={`font-semibold ${balance > 0 ? 'text-red-600' : 'text-gray-500'}`}>${balance.toFixed(2)}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1 border-t border-gray-100" onClick={(e) => e.stopPropagation()}>
                      {balance > 0 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            sendBalanceRequest(String(o.id))
                              .then(() => alert('Balance request sent to ' + o.customer_email))
                              .catch((err: Error) => alert('Failed: ' + err.message));
                          }}
                          className="text-xs font-medium text-green-700 bg-green-50 px-3 py-1.5 rounded-lg"
                        >
                          Request Balance
                        </button>
                      )}
                      {PRODUCTION_STARTABLE(o.status) && (
                        <button
                          onClick={(e) => { e.stopPropagation(); statusMutation.mutate({ id: o.id, status: 'in_production' }); }}
                          className="text-xs font-medium text-amber-700 bg-amber-50 px-3 py-1.5 rounded-lg"
                        >
                          Start Production
                        </button>
                      )}
                      {o.status === 'in_production' && (
                        <button
                          onClick={(e) => { e.stopPropagation(); statusMutation.mutate({ id: o.id, status: 'ready' }); }}
                          className="text-xs font-medium text-emerald-700 bg-emerald-50 px-3 py-1.5 rounded-lg"
                        >
                          Mark Ready
                        </button>
                      )}
                      {o.status !== 'completed' && (
                        <button
                          onClick={(e) => { e.stopPropagation(); statusMutation.mutate({ id: o.id, status: 'completed' }); }}
                          className="text-xs font-medium text-blue-700 bg-blue-50 px-3 py-1.5 rounded-lg"
                        >
                          Mark Complete
                        </button>
                      )}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          const orderId = String(o.id);
                          setTimeout(() => {
                            if (confirm('Delete this order?')) {
                              deleteQuoteMutation.mutate(orderId);
                            }
                          }, 50);
                        }}
                        className="text-xs font-medium text-red-600 bg-red-50 px-3 py-1.5 rounded-lg flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" />
                        Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop table view */}
            <div className="hidden lg:block bg-white rounded-xl border border-gray-200">
              <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 text-left text-gray-500">
                      <th className="px-4 py-3 font-medium">Order #</th>
                      <th className="px-4 py-3 font-medium">Date</th>
                      <th className="px-4 py-3 font-medium">Customer</th>
                      <th className="px-4 py-3 font-medium">Product</th>
                      <th className="px-4 py-3 font-medium">Qty</th>
                      <th className="px-4 py-3 font-medium text-right">Total</th>
                      <th className="px-4 py-3 font-medium text-right">Collected</th>
                      <th className="px-4 py-3 font-medium text-right">Balance Due</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {orders.map((o: Order) => (
                      <tr key={o.id} onClick={() => setDetailQuote(o)} className="hover:bg-gray-50 cursor-pointer">
                        <td className="px-4 py-3 text-gray-900 font-medium">#{String(o.id)}</td>
                        <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                          {new Date(o.created_at).toLocaleDateString()}
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-gray-900">{o.customer_name}</div>
                          <div className="text-xs text-gray-400">{o.customer_email}</div>
                        </td>
                        <td className="px-4 py-3 text-gray-600 max-w-[180px] truncate" title={o.product_name}>{o.product_name}</td>
                        <td className="px-4 py-3 text-gray-600">{o.quantity}</td>
                        <td className="px-4 py-3 text-gray-600 text-right whitespace-nowrap">
                          {o.estimated_price != null
                            ? `$${Number(o.estimated_price).toFixed(2)}`
                            : '--'}
                        </td>
                        {/* Collected / due come from the resolved money block
                            (invoice wins when one exists) — the quote's
                            deposit_amount alone showed "$336 due" on orders
                            the invoice list said were paid in full. */}
                        <td className="px-4 py-3 text-green-600 font-medium text-right whitespace-nowrap">
                          {(() => {
                            const m = (o as { money?: OrderMoney }).money;
                            if (m) return m.collected > 0 ? `$${m.collected.toFixed(2)}` : '--';
                            return o.accepted_at && o.deposit_amount != null && Number(o.deposit_amount) > 0
                              ? `$${Number(o.deposit_amount).toFixed(2)}`
                              : '--';
                          })()}
                        </td>
                        <td className="px-4 py-3 text-red-600 font-medium text-right whitespace-nowrap">
                          {(() => {
                            const m = (o as { money?: OrderMoney }).money;
                            if (m) return m.total <= 0 ? '--' : `$${m.due.toFixed(2)}`;
                            const total = o.estimated_price != null ? Number(o.estimated_price) : 0;
                            if (total <= 0) return '--';
                            if (o.balance_paid_at) return '$0.00';
                            const paid = o.accepted_at && o.deposit_amount != null ? Number(o.deposit_amount) : 0;
                            return `$${(total - paid).toFixed(2)}`;
                          })()}
                        </td>
                        <td className="px-6 py-3">
                          <StatusBadge status={o.status} />
                          <div><BlanksBadge status={(o as any).blanks_status} poNumber={(o as any).blanks_po_number} /></div>
                        </td>
                        <td className="px-6 py-3 relative" onClick={(e) => e.stopPropagation()}>
                          <button
                            onClick={(e) => toggleRowActionMenu(o.id, e)}
                            className="flex items-center gap-1 text-gray-500 hover:text-gray-700 text-sm"
                          >
                            Actions <ChevronDown className="w-3 h-3" />
                          </button>
                          {openActionMenu === o.id && actionMenuPos && (
                            <div
                              className="fixed z-50 bg-white rounded-lg shadow-lg border border-gray-200 py-1 w-48 overflow-y-auto overscroll-contain"
                              style={actionMenuPos}
                              data-row-action-menu
                            >
                              {o.estimated_price != null && o.deposit_amount != null && Number(o.estimated_price) - Number(o.deposit_amount) > 0 && (
                                <button
                                  onClick={() => {
                                    const orderId = String(o.id);
                                    setOpenActionMenu(null);
                                    sendBalanceRequest(orderId)
                                      .then(() => alert('Balance payment request sent to ' + o.customer_email))
                                      .catch((err: Error) => alert('Failed: ' + err.message));
                                  }}
                                  className="w-full text-left px-4 py-2 text-sm hover:bg-green-50 text-green-700 font-medium"
                                >
                                  Request Balance Payment
                                </button>
                              )}
                              {PRODUCTION_STARTABLE(o.status) && (
                                <button
                                  onClick={() => { setOpenActionMenu(null); statusMutation.mutate({ id: o.id, status: 'in_production' }); }}
                                  className="w-full text-left px-4 py-2 text-sm hover:bg-amber-50 text-amber-700 font-medium"
                                >
                                  Start Production
                                </button>
                              )}
                              {o.status === 'in_production' && (
                                <button
                                  onClick={() => { setOpenActionMenu(null); statusMutation.mutate({ id: o.id, status: 'ready' }); }}
                                  className="w-full text-left px-4 py-2 text-sm hover:bg-emerald-50 text-emerald-700 font-medium"
                                >
                                  Mark Ready
                                </button>
                              )}
                              {['completed']
                                .filter((s) => s !== o.status)
                                .map((s) => (
                                  <button
                                    key={s}
                                    onClick={() =>
                                      statusMutation.mutate({ id: o.id, status: s })
                                    }
                                    className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 capitalize"
                                  >
                                    Mark Complete
                                  </button>
                                ))}
                              <div className="border-t border-gray-100 mt-1 pt-1">
                                <button
                                  onClick={() => {
                                    const orderId = String(o.id);
                                    setOpenActionMenu(null);
                                    setTimeout(() => {
                                      if (confirm('Delete this order? This cannot be undone.')) {
                                        deleteQuoteMutation.mutate(orderId);
                                      }
                                    }, 50);
                                  }}
                                  className="w-full text-left px-4 py-2 text-sm text-red-600 hover:bg-red-50"
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                    {orders.length === 0 && !ordersQuery.isLoading && (
                      <tr>
                        <td colSpan={10} className="px-6 py-8 text-center text-gray-400">
                          No orders found
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
            </div>
          </div>
        )}

        {/* Invoices Section */}
        {activeSection === 'invoices' && (
          <div className="pt-6">
            {invoiceView === 'list' && (
              <>
                <div className="flex flex-wrap items-center justify-between mb-3 gap-3">
                  <h2 className="text-lg md:text-xl font-display font-bold text-gray-900">Invoices</h2>
                  <div className="relative flex-1 min-w-[200px] max-w-sm">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                      type="text"
                      value={invoiceSearch}
                      onChange={(e) => setInvoiceSearch(e.target.value)}
                      placeholder="Search orders / customers…"
                      className="w-full pl-9 pr-8 py-1.5 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-500"
                    />
                    {invoiceSearch && (
                      <button onClick={() => setInvoiceSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2 w-full md:w-auto">
                   <div className="flex items-center gap-2 flex-wrap flex-1 min-w-0">
                    {(['all', 'draft', 'sent', 'partial', 'paid', 'overdue', 'archived'] as InvoiceFilter[]).map(f => (
                      <button
                        key={f}
                        onClick={() => setInvoiceFilter(f)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                          invoiceFilter === f ? 'bg-red-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-100 border border-gray-200'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                   </div>
                    <button
                      onClick={() => setQuickBillOpen(true)}
                      title="Bill a customer right now — name, amount, send or mark paid"
                      className="flex items-center gap-1 bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap"
                    >
                      <DollarSign className="w-3.5 h-3.5" />
                      Quick bill
                    </button>
                    <button
                      onClick={() => { resetInvoiceForm(); setInvoiceView('create'); }}
                      className="flex items-center gap-1 bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      New
                    </button>
                  </div>
                </div>

                {/* Invoice Table */}
                <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
                  {/* Mobile card view — grey canvas + white cards so each
                      invoice reads as its own section */}
                  <div className="space-y-3 bg-gray-100 p-3 md:hidden">
                    {invoicesQuery.isLoading ? (
                      <div className="px-4 py-12 text-center text-gray-400"><Loader2 className="w-6 h-6 animate-spin mx-auto" /></div>
                    ) : visibleInvoices.length === 0 ? (
                      <div className="px-4 py-12 text-center text-gray-400">No invoices found</div>
                    ) : visibleInvoices.map((inv: Invoice) => (
                      <div key={inv.id} className="rounded-xl border border-gray-200 bg-white p-4 space-y-2 shadow-sm">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-gray-900 text-sm">
                            {inv.invoice_number}
                            {orderNumber(inv.quote_id) && <span className="ml-2 font-normal text-xs text-gray-500">Order {orderNumber(inv.quote_id)}</span>}
                          </span>
                          <StatusBadge status={inv.status} />
                        </div>
                        <div className="text-sm text-gray-700">{inv.customer_name}</div>
                        <div className="text-xs text-gray-500">{inv.customer_email}</div>
                        <div className="flex items-center gap-4 text-xs flex-wrap">
                          <span className="text-gray-500">{new Date(inv.created_at).toLocaleDateString()}</span>
                          <span className="font-semibold text-gray-900">Total: ${Number(inv.total).toFixed(2)}</span>
                          {Number(inv.amount_paid) > 0 && (
                            <span className="text-green-600 font-medium">Paid: ${Number(inv.amount_paid).toFixed(2)}</span>
                          )}
                          <span className="text-red-600 font-medium">Due: ${Number(inv.amount_due).toFixed(2)}</span>
                        </div>
                        <div className="flex flex-wrap gap-2 pt-1">
                          <button onClick={() => openInvoiceEditor(inv)} className="text-xs font-medium text-gray-600 bg-gray-100 px-3 py-1.5 rounded-lg">Edit</button>
                          {inv.status === 'draft' && <button onClick={() => sendInvoiceMutation.mutate(inv.id)} disabled={sendInvoiceMutation.isPending} className="text-xs font-medium text-blue-600 bg-blue-50 px-3 py-1.5 rounded-lg">Send</button>}
                          {inv.status !== 'paid' && inv.status !== 'draft' && Number(inv.amount_due) > 0 && (
                            <button onClick={() => sendInvoiceMutation.mutate(inv.id)} disabled={sendInvoiceMutation.isPending} className="text-xs font-medium text-blue-600 bg-blue-50 px-3 py-1.5 rounded-lg">
                              {Number(inv.amount_paid) > 0 ? 'Send Balance' : 'Resend'}
                            </button>
                          )}
                          {inv.customer_phone && inv.status !== 'paid' && Number(inv.amount_due) > 0 && (
                            <button onClick={() => textInvoiceMutation.mutate(inv.id)} disabled={textInvoiceMutation.isPending} className="text-xs font-medium text-purple-600 bg-purple-50 px-3 py-1.5 rounded-lg">
                              {textInvoiceMutation.isPending && textInvoiceMutation.variables === inv.id ? 'Texting…' : 'Text'}
                            </button>
                          )}
                          {canTakePayment(inv) && (
                            <button onClick={() => { setRecordPaymentInvoice(inv); setPaymentAmount(String(Math.max(0, Number(inv.total) - Number(inv.amount_paid || 0)).toFixed(2))); setPaymentMethod('cash'); }} className="text-xs font-semibold text-white bg-green-600 px-3 py-1.5 rounded-lg">
                              {Number(inv.amount_paid) > 0 ? 'Collect balance' : 'Mark paid'}
                            </button>
                          )}
                          <button onClick={() => printInvoice(inv.id)} className="text-xs font-medium text-gray-600 bg-gray-100 px-3 py-1.5 rounded-lg">Print</button>
                          <button onClick={() => { setPurchasingInvoiceId(inv.id); setActiveSection('purchasing'); }} className="text-xs font-medium text-gray-600 bg-gray-100 px-3 py-1.5 rounded-lg">Order blanks</button>
                          <button
                            onClick={async () => { if (await confirmDestructive(`Close out ${inv.invoice_number}? It leaves the invoice list but keeps its history.`)) archiveInvoiceMutation.mutate({ id: inv.id, reason: inv.status === 'paid' ? 'closed' : 'void' }); }}
                            className="text-xs font-medium text-gray-700 bg-gray-100 px-3 py-1.5 rounded-lg"
                          >
                            {inv.status === 'paid' ? 'Close out' : 'Void'}
                          </button>
                          <button onClick={async () => { if (await confirmDestructive('Delete this invoice? This cannot be undone.')) deleteInvoiceMutation.mutate(inv.id); }} className="text-xs font-medium text-red-600 bg-red-50 px-3 py-1.5 rounded-lg">Delete</button>
                        </div>
                      </div>
                    ))}
                  </div>
                  {/* Desktop table — from md up, one row per invoice so the
                      full width is used instead of stacked cards */}
                    <table className="hidden md:table w-full text-sm">
                      <thead>
                        <tr className="bg-gray-50 text-left text-gray-500 text-xs">
                          {invoiceSortTh('invoice_number', 'Invoice #')}
                          {invoiceSortTh('quote_id', 'Order #')}
                          {invoiceSortTh('created_at', 'Date')}
                          {invoiceSortTh('customer_name', 'Customer')}
                          {invoiceSortTh('customer_email', 'Email')}
                          {invoiceSortTh('total', 'Total', true)}
                          {invoiceSortTh('amount_paid', 'Paid', true)}
                          {invoiceSortTh('amount_due', 'Due', true)}
                          {invoiceSortTh('status', 'Status')}
                          <th className="px-3 py-2 font-medium whitespace-nowrap">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {invoicesQuery.isLoading ? (
                          <tr><td colSpan={10} className="px-3 py-12 text-center text-gray-400"><Loader2 className="w-6 h-6 animate-spin mx-auto" /></td></tr>
                        ) : visibleInvoices.length === 0 ? (
                          <tr><td colSpan={10} className="px-3 py-12 text-center text-gray-400">No invoices found</td></tr>
                        ) : visibleInvoices.map((inv: Invoice) => (
                          <tr key={inv.id} onClick={() => openInvoiceEditor(inv)} className="hover:bg-gray-50 cursor-pointer">
                            <td className="px-3 py-2 font-medium text-gray-900 whitespace-nowrap">{inv.invoice_number}</td>
                            <td className="px-3 py-2 text-gray-600 whitespace-nowrap">
                              {inv.quote_id != null ? (
                                <a href={`/admin/order/${inv.quote_id}`} onClick={(e) => e.stopPropagation()} className="hover:underline" title="Open the order">
                                  {orderNumber(inv.quote_id)}
                                </a>
                              ) : <span className="text-gray-300">—</span>}
                            </td>
                            <td className="px-3 py-2 text-gray-500 whitespace-nowrap">{new Date(inv.created_at).toLocaleDateString()}</td>
                            <td className="px-3 py-2 text-gray-900"><div className="truncate" title={inv.customer_name}>{inv.customer_name}</div></td>
                            <td className="px-3 py-2 text-gray-500"><div className="truncate" title={inv.customer_email}>{inv.customer_email}</div></td>
                            <td className="px-3 py-2 text-right font-medium text-gray-900 whitespace-nowrap">${Number(inv.total).toFixed(2)}</td>
                            <td className="px-3 py-2 text-right text-green-600 whitespace-nowrap">${Number(inv.amount_paid).toFixed(2)}</td>
                            <td className="px-3 py-2 text-right font-medium text-red-600 whitespace-nowrap">${Number(inv.amount_due).toFixed(2)}</td>
                            <td className="px-3 py-2 whitespace-nowrap"><StatusBadge status={inv.status} /></td>
                            <td className="px-3 py-2 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                              <div className="flex items-center gap-1">
                                <button
                                  title="Edit"
                                  onClick={() => openInvoiceEditor(inv)}
                                  className="p-1.5 text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded transition-colors"
                                >
                                  <Eye className="w-4 h-4" />
                                </button>
                                {((inv.status === 'draft') || mayOweMoney(inv)) && (
                                  <button
                                    title={inv.status === 'draft' ? 'Send' : Number(inv.amount_paid) > 0 ? 'Send balance' : 'Resend'}
                                    onClick={() => sendInvoiceMutation.mutate(inv.id)}
                                    disabled={sendInvoiceMutation.isPending}
                                    className="p-1.5 text-blue-600 hover:text-blue-700 hover:bg-blue-50 rounded transition-colors"
                                  >
                                    <Send className="w-4 h-4" />
                                  </button>
                                )}
                                {inv.customer_phone && mayOweMoney(inv) && (
                                  <button
                                    title={`Text the invoice link to ${inv.customer_phone}`}
                                    onClick={() => textInvoiceMutation.mutate(inv.id)}
                                    disabled={textInvoiceMutation.isPending}
                                    className="p-1.5 text-purple-600 hover:text-purple-700 hover:bg-purple-50 rounded transition-colors"
                                  >
                                    <MessageSquare className="w-4 h-4" />
                                  </button>
                                )}
                                {canTakePayment(inv) && (
                                  <button
                                    title={Number(inv.amount_paid) > 0 ? 'Collect the balance (cash, Zelle, card…)' : 'Mark paid — record cash, Zelle, check or card taken in person'}
                                    onClick={() => { setRecordPaymentInvoice(inv); setPaymentAmount(String(Math.max(0, Number(inv.total) - Number(inv.amount_paid || 0)).toFixed(2))); setPaymentMethod('cash'); }}
                                    className="flex items-center gap-1 px-2 py-1 text-xs font-semibold text-green-700 bg-green-50 hover:bg-green-100 rounded transition-colors whitespace-nowrap"
                                  >
                                    <DollarSign className="w-3.5 h-3.5" />
                                    {Number(inv.amount_paid) > 0 ? 'Collect' : 'Mark paid'}
                                  </button>
                                )}
                                <button
                                  title={inv.status === 'paid' ? 'Close out — archive this paid invoice' : 'Void — archive this invoice without deleting it'}
                                  onClick={async () => { if (await confirmDestructive(`Close out ${inv.invoice_number}? It leaves the invoice list but keeps its history.`)) archiveInvoiceMutation.mutate({ id: inv.id, reason: inv.status === 'paid' ? 'closed' : 'void' }); }}
                                  className="p-1.5 text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded transition-colors"
                                >
                                  <Archive className="w-4 h-4" />
                                </button>
                                <button
                                  title="Print invoice"
                                  onClick={() => printInvoice(inv.id)}
                                  className="p-1.5 text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded transition-colors"
                                >
                                  <Printer className="w-4 h-4" />
                                </button>
                                <button
                                  title="Order blanks (S&S)"
                                  onClick={() => { setPurchasingInvoiceId(inv.id); setActiveSection('purchasing'); }}
                                  className="p-1.5 text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded transition-colors"
                                >
                                  <Package className="w-4 h-4" />
                                </button>
                                <button
                                  title="Delete"
                                  onClick={async () => { if (await confirmDestructive('Delete this invoice? This cannot be undone.')) deleteInvoiceMutation.mutate(inv.id); }}
                                  className="p-1.5 text-red-600 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                </div>
              </>
            )}

            {/* Create Invoice Form */}
            {invoiceView === 'create' && (
              <div>
                <div className="flex items-center gap-4 mb-6">
                  <button onClick={() => { setInvoiceView('list'); resetInvoiceForm(); }} className="text-gray-400 hover:text-gray-600"><ArrowLeft className="w-5 h-5" /></button>
                  <h2 className="text-2xl font-display font-bold text-gray-900">{editingInvoiceId ? 'Edit Invoice' : 'New Invoice'}</h2>
                  {(editingInvoiceFull?.invoice_number || invoiceQuoteId != null) && (
                    <div className="text-sm text-gray-500 flex items-center gap-2 flex-wrap">
                      {editingInvoiceFull?.invoice_number && <span className="font-medium text-gray-700">{editingInvoiceFull.invoice_number}</span>}
                      {invoiceQuoteId != null && (
                        <a href={`/admin/order/${invoiceQuoteId}`} className="hover:underline" title="Open the order">Order {orderNumber(invoiceQuoteId)}</a>
                      )}
                    </div>
                  )}
                  {editingInvoiceId && (
                    <div className="ml-auto relative" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={(e) => toggleRowActionMenu(`inv-editor-${editingInvoiceId}`, e)}
                        className="flex items-center gap-1 text-gray-500 hover:text-gray-700 text-sm"
                      >
                        Actions <ChevronDown className="w-3 h-3" />
                      </button>
                      {openActionMenu === `inv-editor-${editingInvoiceId}` && actionMenuPos && (
                        <div
                          className="fixed z-50 bg-white rounded-xl shadow-xl ring-1 ring-black/5 py-1.5 w-60 overflow-y-auto overscroll-contain text-gray-700"
                          style={actionMenuPos}
                          data-row-action-menu
                        >
                          <button
                            onClick={() => { setOpenActionMenu(null); setPurchasingInvoiceId(editingInvoiceId); setActiveSection('purchasing'); }}
                            className={ROW_ACTION}
                          >
                            <Package className="w-4 h-4 shrink-0 text-gray-400" />
                            Order blanks (S&amp;S)
                          </button>
                          {invoiceQuoteId != null && (
                            <>
                              <button
                                onClick={() => { setOpenActionMenu(null); navigate(`/admin/gangsheet?fromQuote=${invoiceQuoteId}`); }}
                                className={ROW_ACTION}
                              >
                                <GalleryHorizontal className="w-4 h-4 shrink-0 text-gray-400" />
                                Order gang sheets
                              </button>
                              <button
                                onClick={() => { setOpenActionMenu(null); navigate(`/admin/order/${invoiceQuoteId}`); }}
                                className={ROW_ACTION}
                              >
                                <Eye className="w-4 h-4 shrink-0 text-gray-400" />
                                Open full detail
                              </button>
                            </>
                          )}
                          <button
                            onClick={() => { setOpenActionMenu(null); printInvoice(editingInvoiceId); }}
                            className={ROW_ACTION}
                          >
                            <Printer className="w-4 h-4 shrink-0 text-gray-400" />
                            Print invoice
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-6">
                  {/* Customer Info with autocomplete */}
                  <div>
                    <h3 className="text-sm font-semibold text-gray-900 mb-3">Customer Information</h3>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div className="relative">
                        <label className="block text-xs text-gray-500 mb-1">Name *</label>
                        <input
                          type="text"
                          value={invoiceForm.customer_name}
                          onChange={e => { setInvoiceForm(p => ({ ...p, customer_name: e.target.value })); setInvoiceCustomerSuggestOpen(true); }}
                          onFocus={() => setInvoiceCustomerSuggestOpen(true)}
                          onBlur={() => setTimeout(() => setInvoiceCustomerSuggestOpen(false), 150)}
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                          placeholder="Start typing to search customers..."
                        />
                        {/* Customer autocomplete dropdown */}
                        {invoiceCustomerSuggestOpen && invoiceForm.customer_name.length >= 2 && customers.filter((c: Customer) =>
                          c.name.toLowerCase().includes(invoiceForm.customer_name.toLowerCase()) ||
                          c.email.toLowerCase().includes(invoiceForm.customer_name.toLowerCase())
                        ).length > 0 && (
                          <div className="absolute z-30 left-0 right-0 top-full mt-1 bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                            {customers.filter((c: Customer) =>
                              c.name.toLowerCase().includes(invoiceForm.customer_name.toLowerCase()) ||
                              c.email.toLowerCase().includes(invoiceForm.customer_name.toLowerCase())
                            ).slice(0, 8).map((c: Customer) => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={async () => {
                                  // Fetch the full record so we get address fields
                                  // even if the cached list omitted them.
                                  let full: Customer & { address_street?: string; address_city?: string; address_state?: string; address_zip?: string } = c;
                                  try {
                                    const r = await fetch(`/api/admin/customers/${c.id}`, { headers: { Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` } });
                                    if (r.ok) full = { ...c, ...(await r.json()) };
                                  } catch { /* fall through to list data */ }
                                  setInvoiceForm(p => ({
                                    ...p,
                                    customer_name: full.name || c.name,
                                    customer_email: full.email || c.email,
                                    customer_phone: full.phone || p.customer_phone,
                                    customer_address: [full.address_street, full.address_city, full.address_state, full.address_zip].filter(Boolean).join(', ') || p.customer_address,
                                  }));
                                  setInvoiceShipTo({
                                    name: full.name || c.name,
                                    street: full.address_street || '',
                                    city: full.address_city || '',
                                    state: full.address_state || '',
                                    zip: full.address_zip || '',
                                  });
                                  setShippingRates([]);
                                  setInvoiceCustomerSuggestOpen(false);
                                }}
                                className="w-full text-left px-3 py-2 text-sm hover:bg-red-50 transition flex justify-between items-center"
                              >
                                <span className="font-medium text-gray-900">{c.name}</span>
                                <span className="text-xs text-gray-400">{c.email}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Email *</label>
                        <input type="email" value={invoiceForm.customer_email} onChange={e => setInvoiceForm(p => ({ ...p, customer_email: e.target.value }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" placeholder="email@example.com" />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Phone</label>
                        <input type="tel" value={invoiceForm.customer_phone} onChange={e => setInvoiceForm(p => ({ ...p, customer_phone: e.target.value }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" placeholder="(555) 000-0000" />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs text-gray-500 mb-1">Also email (CC)</label>
                        <input value={invoiceForm.cc_emails} onChange={e => setInvoiceForm(p => ({ ...p, cc_emails: e.target.value }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" placeholder="ap@company.com, manager@company.com (max 5)" />
                        <p className="mt-1 text-[11px] text-gray-500">Copied on the invoice and every payment email. The address above stays the primary.</p>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs text-gray-500 mb-1">Order</label>
                        <select
                          value={invoiceQuoteId != null ? String(invoiceQuoteId) : ''}
                          onChange={e => setInvoiceQuoteId(e.target.value ? Number(e.target.value) : null)}
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-500"
                        >
                          <option value="">
                            {editingInvoiceId
                              ? (invoiceOrderEmail.includes('@') ? 'No order linked' : 'Enter the customer email to pick an order')
                              : 'New order (TSB-# assigned on save)'}
                          </option>
                          {invoiceQuoteId != null && !invoiceOrderOptions.some((q: Quote) => Number(q.id) === invoiceQuoteId) && (
                            <option value={String(invoiceQuoteId)}>{orderNumber(invoiceQuoteId)}</option>
                          )}
                          {invoiceOrderOptions.map((q: Quote) => (
                            <option key={q.id} value={String(q.id)}>
                              {orderNumber(q.id)} · {q.product_name || q.productName || 'Custom order'} · {new Date(q.created_at || q.createdAt).toLocaleDateString()} · {q.status.replace(/_/g, ' ')}
                            </option>
                          ))}
                        </select>
                        <p className="mt-1 text-[11px] text-gray-500">
                          {invoiceOrdersQuery.isFetching
                            ? 'Looking up this customer\u2019s orders\u2026'
                            : editingInvoiceId
                              ? 'Puts the order number (TSB-#) on the invoice and shows the invoice on the order page.'
                              : 'Every invoice gets an order number. Leave this on New order to open one, or pick an existing quote so the invoice joins that order.'}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3">
                      <label className="block text-xs text-gray-500 mb-1">Shipping Address</label>
                      <AddressAutocompleteInput
                        mode="full"
                        value={invoiceForm.customer_address}
                        onChange={(v) => setInvoiceForm(p => ({ ...p, customer_address: v }))}
                        placeholder="Street address, City, State, ZIP"
                        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                      />
                    </div>
                  </div>

                  {/* Product Search */}
                  <div>
                    <h3 className="text-sm font-semibold text-gray-900 mb-3">Add Products from Catalog</h3>
                    <div className="relative">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                      <input
                        type="text"
                        value={invoiceProductSearch}
                        onChange={e => setInvoiceProductSearch(e.target.value)}
                        className="w-full pl-10 pr-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                        placeholder="Search products to add as line items..."
                      />
                    </div>
                    {invoiceProductSearch.length >= 2 && (invoiceSearchProducts.length > 0 || matchingCustomProducts.length > 0) && (
                      <div className="mt-2 border border-gray-200 rounded-lg max-h-64 overflow-y-auto divide-y divide-gray-100">
                        {/* Custom Products */}
                        {matchingCustomProducts.map((cp: CustomProduct) => (
                          <button
                            key={`custom-${cp.id}`}
                            onClick={() => {
                              addInvoiceItem(cp.name, 1, cp.price || 0, 0);
                              setInvoiceProductSearch('');
                            }}
                            className="w-full text-left px-3 py-2.5 hover:bg-gray-50 text-sm flex items-center gap-3"
                          >
                            {cp.image_url ? (
                              <img src={cp.image_url} alt="" className="h-10 w-10 rounded bg-gray-100 object-contain flex-shrink-0" />
                            ) : (
                              <div className="h-10 w-10 rounded bg-orange-100 flex items-center justify-center flex-shrink-0">
                                <span className="text-orange-600 text-xs font-bold">CP</span>
                              </div>
                            )}
                            <div className="flex-1 min-w-0">
                              <p className="text-gray-900 font-medium truncate">{cp.name}</p>
                              <p className="text-xs text-orange-600">{cp.category || 'Custom Product'} {cp.price_unit ? `(${cp.price_unit})` : ''}</p>
                            </div>
                            <div className="text-right flex-shrink-0">
                              {cp.price ? (
                                <p className="text-sm font-semibold text-green-700">${Number(cp.price).toFixed(2)}</p>
                              ) : (
                                <p className="text-xs text-gray-400">No price</p>
                              )}
                            </div>
                          </button>
                        ))}
                        {/* S&S Products */}
                        {invoiceSearchProducts.slice(0, 10).map((p: Product) => {
                          const wholesale = p.base_price && Number(p.base_price) > 0 ? Number(p.base_price) : null;
                          const customP = p.custom_price ? Number(p.custom_price) : null;
                          return (
                            <button
                              key={p.id}
                              onClick={() => {
                                // Open the size/color configurator instead of
                                // immediately adding a single qty-1 line.
                                openProductConfigurator(p);
                                setInvoiceProductSearch('');
                              }}
                              className="w-full text-left px-3 py-2.5 hover:bg-gray-50 text-sm flex items-center gap-3"
                            >
                              {p.image_url ? (
                                <img src={String(p.image_url)} alt="" className="h-10 w-10 rounded bg-gray-100 object-contain flex-shrink-0" />
                              ) : (
                                <div className="h-10 w-10 rounded bg-gray-100 flex-shrink-0" />
                              )}
                              <div className="flex-1 min-w-0">
                                <p className="text-gray-900 font-medium truncate">{p.name}</p>
                                <p className="text-xs text-gray-500">{p.brand} &middot; {p.category}</p>
                              </div>
                              <div className="text-right flex-shrink-0">
                                {wholesale && <p className="text-[10px] text-gray-400">Wholesale: ${wholesale.toFixed(2)}</p>}
                                {customP ? (
                                  <p className="text-sm font-semibold text-green-700">${customP.toFixed(2)}</p>
                                ) : wholesale ? (
                                  <p className="text-sm text-gray-600">${wholesale.toFixed(2)}</p>
                                ) : (
                                  <p className="text-xs text-gray-400">No price</p>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Mockup — Design Studio handoff */}
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-semibold text-gray-900">Mockup</h3>
                      {invoiceForm.mockup_id && (
                        <button
                          type="button"
                          onClick={() => setInvoiceForm((p) => ({ ...p, mockup_id: null, mockup_preview_url: null, mockup_preview_url_back: null }))}
                          className="text-xs text-gray-500 hover:text-red-600"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    {invoiceForm.mockup_preview_url || invoiceForm.mockup_preview_url_back || invoiceForm.extra_mockups.length > 0 ? (
                      <div className="border border-gray-200 rounded-lg p-3 bg-gray-50">
                        {/* All mockups render as EQUAL cards on one wrapping
                            row — primary (front/back) first, then extras.
                            Kevin 2026-09-09: same size, same line. */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                          {invoiceForm.mockup_preview_url && (
                            <div className="flex flex-col items-center">
                              <img src={invoiceForm.mockup_preview_url} alt="Mockup front" className="w-full h-40 object-contain bg-white rounded border border-gray-200" />
                              <span className="mt-1 text-[10px] uppercase tracking-wider text-gray-500">{invoiceForm.mockup_preview_url_back ? 'Front' : 'Mockup 1'}</span>
                            </div>
                          )}
                          {invoiceForm.mockup_preview_url_back && (
                            <div className="flex flex-col items-center">
                              <img src={invoiceForm.mockup_preview_url_back} alt="Mockup back" className="w-full h-40 object-contain bg-white rounded border border-gray-200" />
                              <span className="mt-1 text-[10px] uppercase tracking-wider text-gray-500">Back</span>
                            </div>
                          )}
                          {invoiceForm.extra_mockups.map((m, i) => (
                            <div key={`${m.front}-${i}`} className="relative flex flex-col items-center">
                              {/* Older rows may have front=null (back-only
                                  studio saves) — show the back instead of a
                                  broken image. */}
                              <img src={m.front || m.back || undefined} alt={`Mockup ${i + 2}`} className="w-full h-40 object-contain bg-white rounded border border-gray-200" />
                              <span className="mt-1 text-[10px] uppercase tracking-wider text-gray-500">Mockup {i + 2}</span>
                              <button
                                type="button"
                                aria-label="Remove mockup"
                                onClick={async () => {
                                  const next = invoiceForm.extra_mockups.filter((_, j) => j !== i);
                                  setInvoiceForm((p) => ({ ...p, extra_mockups: p.extra_mockups.filter((_, j) => j !== i) }));
                                  // On a saved invoice, persist right away —
                                  // the local-only removal silently came back
                                  // on reopen if the admin never hit Update.
                                  if (editingInvoiceId) {
                                    try {
                                      await updateInvoice(editingInvoiceId, { extra_mockups: next });
                                      queryClient.invalidateQueries({ queryKey: ['admin', 'invoices'] });
                                    } catch {
                                      toast('Failed to remove mockup on the server — hit Update to retry', 'error');
                                    }
                                  }
                                }}
                                className="absolute right-1 top-1 h-5 w-5 rounded-full bg-black/60 text-[10px] leading-5 text-white"
                              >✕</button>
                            </div>
                          ))}
                        </div>
                        {(invoiceForm.mockup_preview_url || invoiceForm.mockup_preview_url_back) && (
                          <button
                            type="button"
                            onClick={() => handleOpenStudioForInvoice()}
                            disabled={openingStudio}
                            className="mt-3 text-xs font-medium text-red-600 hover:text-red-700 disabled:opacity-50"
                          >
                            {openingStudio ? 'Opening…' : 'Edit / Re-render in Design Studio'}
                          </button>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleOpenStudioForInvoice()}
                        disabled={openingStudio || !invoiceForm.customer_name || !invoiceForm.customer_email}
                        className="w-full border-2 border-dashed border-gray-300 hover:border-emerald-500 rounded-lg p-6 text-sm text-gray-600 hover:text-emerald-700 transition disabled:opacity-50"
                        title={!invoiceForm.customer_name || !invoiceForm.customer_email ? 'Enter customer name + email first' : 'Open Design Studio to build a mockup attached to this invoice'}
                      >
                        {openingStudio ? 'Opening…' : '+ Design Mockup in Studio'}
                      </button>
                    )}
                    <div className="mt-2 flex flex-wrap gap-3">
                      <button
                        type="button"
                        onClick={() => handleOpenStudioForInvoice(true)}
                        disabled={openingStudio}
                        className="text-xs font-medium text-emerald-700 hover:text-emerald-800 disabled:opacity-50"
                      >
                        {openingStudio ? 'Opening…' : '+ Design another mockup in Studio'}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setMockupPickerFor('invoice'); setMockupPickerSearch(''); setMockupPickerOpen(true); }}
                        className="text-xs font-medium text-blue-600 hover:text-blue-700"
                      >
                        + Attach an existing mockup
                      </button>
                    </div>
                  </div>

                  {/* Line Items */}
                  <div>
                    <h3 className="text-sm font-semibold text-gray-900 mb-3">Line Items</h3>
                    {/* overflow must stay visible: the Description autocomplete
                        dropdown on the last row opens past the container edge
                        and overflow-hidden clips it out of existence. */}
                    <div className="border border-gray-200 rounded-lg">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="bg-gray-50 text-left text-gray-500 [&>th:first-child]:rounded-tl-lg [&>th:last-child]:rounded-tr-lg">
                            <th className="px-3 py-2 font-medium">Description</th>
                            <th className="px-2 py-2 font-medium w-24 hidden md:table-cell">Color</th>
                            <th className="px-2 py-2 font-medium w-16 hidden md:table-cell">Size</th>
                            <th className="px-2 py-2 font-medium w-20">Qty</th>
                            <th className="px-2 py-2 font-medium w-16 hidden md:table-cell" title="Wholesale blank cost (live S&S) — not billed">Cost</th>
                            <th className="px-2 py-2 font-medium w-20">Price</th>
                            <th className="px-2 py-2 font-medium w-20 hidden md:table-cell">Wt (oz)</th>
                            <th className="px-2 py-2 font-medium w-20 hidden md:table-cell">Ship $</th>
                            <th className="px-2 py-2 font-medium w-20 text-right">Total</th>
                            <th className="px-2 py-2 w-8"></th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {invoiceForm.items.map((item, idx) => {
                            const itemShip = (item.shipping_cost || 0) * item.quantity;
                            const itemTotal = (item.quantity * item.unit_price) + itemShip;
                            return (
                            <tr key={idx}>
                              <td className="px-3 py-2">
                                <div className="relative">
                                  <input
                                    type="text"
                                    value={item.description}
                                    onChange={e => { handleInvoiceItemChange(idx, 'description', e.target.value); setInvoiceLineSearchIdx(idx); }}
                                    onFocus={() => setInvoiceLineSearchIdx(idx)}
                                    onBlur={() => setInvoiceLineSearchIdx(cur => (cur === idx ? null : cur))}
                                    list={item.item_type === 'fee' ? 'inv-fee-presets' : undefined}
                                    className={`w-full border rounded px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red-500 ${item.item_type === 'fee' ? 'border-amber-300 bg-amber-50' : 'border-gray-200'}`}
                                    placeholder={item.item_type === 'fee' ? 'Fee / charge (pick one or type your own)' : 'Item description or search catalog…'}
                                  />
                                  {invoiceLineSearchIdx === idx && item.item_type !== 'fee' && (item.description || '').length >= 2 && (invoiceSearchProducts.length > 0 || matchingCustomProducts.length > 0) && (
                                    <div className="absolute left-0 top-full mt-1 z-30 bg-white border border-gray-200 rounded-lg shadow-lg max-h-72 overflow-y-auto divide-y divide-gray-100 w-full min-w-[22rem] max-w-[calc(100vw-2rem)]">
                                      {matchingCustomProducts.slice(0, 5).map((cp: CustomProduct) => (
                                        <button
                                          key={`line-custom-${cp.id}`}
                                          // onMouseDown (with preventDefault) so selection wins over the input's blur
                                          onMouseDown={(e) => {
                                            e.preventDefault();
                                            setInvoiceForm(p => {
                                              const items = [...p.items];
                                              const existing = items[idx] ?? { description: '', quantity: 1, unit_price: 0 };
                                              items[idx] = { ...existing, description: cp.name, unit_price: Number(cp.price) || 0 };
                                              return { ...p, items };
                                            });
                                            setInvoiceLineSearchIdx(null);
                                          }}
                                          className="w-full text-left px-3 py-2 hover:bg-gray-50 text-sm flex items-center justify-between gap-2"
                                        >
                                          <span className="truncate">{cp.name} <span className="text-[10px] text-orange-600">Custom</span></span>
                                          {cp.price ? <span className="text-xs font-semibold text-green-700 flex-shrink-0">${Number(cp.price).toFixed(2)}</span> : null}
                                        </button>
                                      ))}
                                      {invoiceSearchProducts.slice(0, 8).map((p: Product) => {
                                        const wholesale = p.base_price && Number(p.base_price) > 0 ? Number(p.base_price) : null;
                                        const customP = p.custom_price ? Number(p.custom_price) : null;
                                        const shown = customP ?? wholesale;
                                        return (
                                          <button
                                            key={`line-ss-${p.id}`}
                                            onMouseDown={(e) => {
                                              e.preventDefault();
                                              openProductConfigurator(p, idx);
                                              setInvoiceLineSearchIdx(null);
                                            }}
                                            className="w-full text-left px-3 py-2 hover:bg-gray-50 text-sm flex items-center gap-3"
                                          >
                                            {p.image_url ? (
                                              <img src={String(p.image_url)} alt="" loading="lazy" className="h-12 w-12 rounded bg-gray-50 border border-gray-100 object-contain flex-shrink-0" />
                                            ) : (
                                              <div className="h-12 w-12 rounded bg-gray-100 flex-shrink-0" />
                                            )}
                                            <span className="min-w-0 flex-1">
                                              <span className="block text-gray-900 leading-snug line-clamp-2">{p.name}</span>
                                              <span className="block text-[11px] text-gray-500 truncate">{[p.brand, p.category].filter(Boolean).join(' · ')}</span>
                                            </span>
                                            {shown != null && <span className="text-sm font-semibold text-gray-800 flex-shrink-0">${shown.toFixed(2)}</span>}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              </td>
                              <td className="px-2 py-2 hidden md:table-cell">
                                <input type="text" value={item.color || ''} onChange={e => handleInvoiceItemChange(idx, 'color' as keyof InvoiceItem, e.target.value)} className="w-full border border-gray-200 rounded px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red-500" placeholder="—" />
                              </td>
                              <td className="px-2 py-2 hidden md:table-cell">
                                <input type="text" value={item.size || ''} onChange={e => handleInvoiceItemChange(idx, 'size' as keyof InvoiceItem, e.target.value)} className="w-full border border-gray-200 rounded px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red-500" placeholder="—" />
                              </td>
                              <td className="px-2 py-2">
                                <input type="number" min="1" value={item.quantity} onChange={e => handleInvoiceItemChange(idx, 'quantity', e.target.value)} className="w-full min-w-[3.5rem] border border-gray-200 rounded px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red-500" />
                              </td>
                              <td className="px-2 py-2 hidden md:table-cell text-xs text-gray-500 whitespace-nowrap">
                                {item.cost != null && item.cost > 0 ? `$${Number(item.cost).toFixed(2)}` : '—'}
                              </td>
                              <td className="px-2 py-2">
                                <div className="relative">
                                  <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-gray-400 text-[10px]">$</span>
                                  <input type="number" step="0.01" min="0" value={item.unit_price} onChange={e => handleInvoiceItemChange(idx, 'unit_price', e.target.value)} className={`w-full pl-4 pr-1 py-1.5 border rounded text-sm focus:outline-none focus:ring-1 focus:ring-red-500 ${item.cost != null && item.cost > 0 && item.unit_price > 0 && item.unit_price <= item.cost ? 'border-red-400 bg-red-50' : 'border-gray-200'}`} />
                                </div>
                              </td>
                              <td className="px-2 py-2 hidden md:table-cell">
                                <input type="number" step="0.1" min="0" value={item.weight_oz || ''} onChange={e => handleInvoiceItemChange(idx, 'weight_oz' as keyof InvoiceItem, e.target.value)} placeholder="oz" className="w-full border border-gray-200 rounded px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red-500" />
                              </td>
                              <td className="px-2 py-2 hidden md:table-cell">
                                <div className="relative">
                                  <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-gray-400 text-[10px]">$</span>
                                  <input type="number" step="0.01" min="0" value={item.shipping_cost || ''} onChange={e => handleInvoiceItemChange(idx, 'shipping_cost' as keyof InvoiceItem, e.target.value)} placeholder="0" className="w-full pl-4 pr-1 py-1.5 border border-gray-200 rounded text-sm focus:outline-none focus:ring-1 focus:ring-red-500" />
                                </div>
                              </td>
                              <td className="px-2 py-2 text-right font-medium text-gray-900 text-xs">
                                ${itemTotal.toFixed(2)}
                              </td>
                              <td className="px-2 py-2">
                                {invoiceForm.items.length > 1 && (
                                  <button onClick={() => removeInvoiceItem(idx)} className="text-gray-400 hover:text-red-500"><Trash2 className="w-4 h-4" /></button>
                                )}
                              </td>
                            </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {/* One-line blanks/margin rollup — per-line costs now live
                        in the table's Cost column. */}
                    {(() => {
                      let matched = 0; let blanks = 0; let margin = 0; let saleExp: string | null = null;
                      invoiceForm.items.forEach((it, i) => {
                        const lc = invLineCosts[i];
                        if (!lc?.style || lc.cost == null) return;
                        matched += it.quantity;
                        blanks += lc.cost * it.quantity;
                        margin += (it.unit_price - lc.cost) * it.quantity;
                        if (lc.sale_expires) saleExp = lc.sale_expires;
                      });
                      if (matched === 0 && !invCostLoading) return null;
                      const soon = saleExp && (new Date(saleExp).getTime() - Date.now()) < 4 * 86400000;
                      return (
                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600">
                          {invCostLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />}
                          <span>{matched} pcs · blanks <span className="font-semibold">${blanks.toFixed(2)}</span> (live S&amp;S)</span>
                          <span className={margin >= 0 ? 'text-green-700 font-semibold' : 'text-red-600 font-semibold'}>gross margin ${margin.toFixed(2)}</span>
                          {saleExp && <span className={soon ? 'text-amber-700 font-semibold' : 'text-gray-400'}>{soon ? '⚠ ' : ''}sale pricing expires {saleExp}</span>}
                        </div>
                      );
                    })()}
                    <div className="mt-3 flex items-center gap-4">
                      <button onClick={() => addInvoiceItem()} className="flex items-center gap-1.5 text-sm text-red-600 hover:text-red-700 font-medium">
                        <Plus className="w-4 h-4" /> Add Item
                      </button>
                      <div className="relative">
                        <button onClick={() => setInvoiceFeeMenuOpen(o => !o)} className="flex items-center gap-1.5 text-sm text-amber-700 hover:text-amber-800 font-medium">
                          <Plus className="w-4 h-4" /> Add fee
                        </button>
                        {invoiceFeeMenuOpen && (
                          <div className="absolute z-20 bottom-full mb-1 left-0 w-60 bg-white border border-gray-200 rounded-lg shadow-lg overflow-hidden">
                            {FEE_PRESETS.map((f) => (
                              <button
                                key={f}
                                type="button"
                                onClick={() => addInvoiceFee(f)}
                                className="w-full text-left px-3 py-2 text-sm text-gray-800 hover:bg-amber-50 border-b border-gray-100 last:border-b-0"
                              >{f}</button>
                            ))}
                            <button
                              type="button"
                              onClick={() => addInvoiceFee('')}
                              className="w-full text-left px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50"
                            >Other / custom…</button>
                          </div>
                        )}
                      </div>
                      <datalist id="inv-fee-presets">
                        {FEE_PRESETS.map((f) => <option key={f} value={f} />)}
                      </datalist>
                    </div>
                  </div>

                  {/* Totals */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="space-y-4">
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Due Date</label>
                        <input type="date" value={invoiceForm.due_date} onChange={e => setInvoiceForm(p => ({ ...p, due_date: e.target.value }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Notes</label>
                        <textarea value={invoiceForm.notes} onChange={e => setInvoiceForm(p => ({ ...p, notes: e.target.value }))} rows={3} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500 resize-none" placeholder="Additional notes..." />
                      </div>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-4 space-y-2">
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-500">Subtotal</span>
                        <span className="font-medium text-gray-900">${calcInvoiceSubtotal().toFixed(2)}</span>
                      </div>
                      {totalWeight > 0 && (
                        <div className="flex justify-between text-sm">
                          <span className="text-gray-500">Total Weight</span>
                          <span className="text-gray-600">{totalWeight.toFixed(1)} oz ({(totalWeight / 16).toFixed(1)} lbs)</span>
                        </div>
                      )}
                      <div className="flex justify-between items-center text-sm gap-2">
                        <span className="text-gray-500">Tax</span>
                        <div className="flex items-center gap-1">
                          <div className="relative w-20">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={invoiceTaxRate}
                              onChange={(e) => setInvoiceTaxRate(e.target.value)}
                              className="w-full pr-5 pl-2 py-1.5 border border-gray-200 rounded text-sm text-right focus:outline-none focus:ring-1 focus:ring-red-500"
                            />
                            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">%</span>
                          </div>
                          <div className="relative w-28">
                            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                            <input type="number" step="0.01" min="0" value={invoiceForm.tax} onChange={e => setInvoiceForm(p => ({ ...p, tax: e.target.value }))} className="w-full pl-5 pr-2 py-1.5 border border-gray-200 rounded text-sm text-right focus:outline-none focus:ring-1 focus:ring-red-500" />
                          </div>
                        </div>
                      </div>
                      <div className="text-sm space-y-2">
                        <div className="flex justify-between items-center">
                          <span className="text-gray-500">Shipping</span>
                          <div className="flex items-center gap-2">
                            <div className="relative w-28">
                              <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                              <input type="number" step="0.01" min="0" value={invoiceForm.shipping} onChange={e => { setInvoiceForm(p => ({ ...p, shipping: e.target.value })); setShippingRates([]); }} className="w-full pl-5 pr-2 py-1.5 border border-gray-200 rounded text-sm text-right focus:outline-none focus:ring-1 focus:ring-red-500" />
                            </div>
                            <button
                              type="button"
                              disabled={loadingRates}
                              onClick={async () => {
                                if (!invoiceShipTo.street || !invoiceShipTo.city || !invoiceShipTo.state || !invoiceShipTo.zip) {
                                  setRatesError('Select a customer with an address first'); return;
                                }
                                if (totalWeight <= 0) {
                                  setRatesError('Add items with weight first'); return;
                                }
                                setRatesError(''); setLoadingRates(true); setShippingRates([]);
                                try {
                                  const r = await fetch('/api/shipping/rates', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
                                    body: JSON.stringify({
                                      toAddress: { name: invoiceShipTo.name, street1: invoiceShipTo.street, city: invoiceShipTo.city, state: invoiceShipTo.state, zip: invoiceShipTo.zip },
                                      weight: totalWeight,
                                    }),
                                  });
                                  if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Failed'); }
                                  const data = await r.json();
                                  setShippingRates(data.rates || []);
                                  if (!data.rates?.length) setRatesError('No rates returned');
                                } catch (err) {
                                  setRatesError(err instanceof Error ? err.message : 'Failed to get rates');
                                } finally {
                                  setLoadingRates(false);
                                }
                              }}
                              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded transition whitespace-nowrap disabled:opacity-50"
                            >
                              {loadingRates ? 'Loading...' : 'Get Rates'}
                            </button>
                          </div>
                        </div>
                        {ratesError && <p className="text-xs text-red-500 text-right">{ratesError}</p>}
                        {shippingRates.length > 0 && (
                          <div className="border border-gray-200 rounded-lg overflow-hidden">
                            {shippingRates.map((rate) => (
                              <button
                                key={rate.id}
                                type="button"
                                onClick={() => { setInvoiceForm(p => ({ ...p, shipping: rate.rate })); setShippingRates([]); }}
                                className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 transition flex items-center justify-between border-b border-gray-100 last:border-0"
                              >
                                <div>
                                  <span className="font-medium text-gray-900">{rate.carrier}</span>
                                  <span className="text-gray-500 ml-1">{rate.service}</span>
                                  {rate.deliveryDays && <span className="text-gray-400 ml-1">({rate.deliveryDays}d)</span>}
                                </div>
                                <span className="font-semibold text-green-700">${Number(rate.rate).toFixed(2)}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex justify-between items-center text-sm">
                        <span className="text-gray-500">Discount</span>
                        <div className="relative w-28">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                          <input type="number" step="0.01" min="0" value={invoiceForm.discount} onChange={e => setInvoiceForm(p => ({ ...p, discount: e.target.value }))} className="w-full pl-5 pr-2 py-1.5 border border-gray-200 rounded text-sm text-right focus:outline-none focus:ring-1 focus:ring-red-500" />
                        </div>
                      </div>
                      <div className="border-t border-gray-200 pt-2 flex justify-between">
                        <span className="text-base font-bold text-gray-900">Total</span>
                        <span className="text-xl font-bold text-gray-900">${calcInvoiceTotal().toFixed(2)}</span>
                      </div>
                      {/* Deposit toggle */}
                      <div className="border-t border-gray-200 pt-2 space-y-1">
                        <label className="flex items-center gap-2 text-sm text-gray-700">
                          <input
                            type="checkbox"
                            checked={invoiceRequireDeposit}
                            onChange={(e) => setInvoiceRequireDeposit(e.target.checked)}
                            className="w-4 h-4 accent-red-600"
                          />
                          Require deposit up front
                        </label>
                        {invoiceRequireDeposit && (
                          <div className="flex items-center gap-2 pl-6 text-sm">
                            <span className="text-gray-500">Deposit %</span>
                            <input
                              type="number"
                              min="1"
                              max="100"
                              value={invoiceDepositPercent}
                              onChange={(e) => setInvoiceDepositPercent(e.target.value)}
                              className="w-16 px-2 py-1 border border-gray-200 rounded text-right"
                            />
                            <span className="text-gray-400 text-xs">
                              (customer pays ${((calcInvoiceTotal() * (parseInt(invoiceDepositPercent, 10) || 0)) / 100).toFixed(2)} now,
                              ${(calcInvoiceTotal() - (calcInvoiceTotal() * (parseInt(invoiceDepositPercent, 10) || 0)) / 100).toFixed(2)} later)
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Payments — only when editing an existing invoice. The
                      list view's Payment button does the same thing, but
                      surfacing it here means an admin who navigated into
                      the Edit screen doesn't have to bounce back out to
                      see or record a payment. */}
                  {editingInvoiceId && (() => {
                    const editingInvoice = editingInvoiceFull
                      ?? invoices.find((i) => String(i.id) === editingInvoiceId);
                    if (!editingInvoice) return null;
                    // Total/Due track the form being edited, not the stored
                    // row — a draft saved at old prices otherwise shows a
                    // stale total here until Update Invoice is clicked.
                    const total = calcInvoiceTotal();
                    const paid = Number(editingInvoice.amount_paid || 0);
                    const due = Math.max(0, total - paid);
                    const savedTotal = Number(editingInvoice.total || 0);
                    const unsaved = Math.abs(total - savedTotal) >= 0.01;
                    const recordedPayments = Array.isArray(editingInvoice.payments)
                      ? editingInvoice.payments
                      : (typeof editingInvoice.payments === 'string'
                          ? JSON.parse(editingInvoice.payments || '[]')
                          : []);
                    return (
                      <div className="border border-gray-200 rounded-lg p-4 bg-gray-50">
                        <div className="flex items-center justify-between mb-3">
                          <h3 className="font-semibold text-gray-900 text-sm">Payments</h3>
                          <StatusBadge status={editingInvoice.status} />
                        </div>
                        <div className="grid grid-cols-3 gap-3 text-sm mb-3">
                          <div>
                            <p className="text-xs text-gray-500">Total</p>
                            <p className="font-semibold text-gray-900">${total.toFixed(2)}</p>
                          </div>
                          <div>
                            <p className="text-xs text-gray-500">Paid</p>
                            <p className="font-semibold text-green-600">${paid.toFixed(2)}</p>
                          </div>
                          <div>
                            <p className="text-xs text-gray-500">Due</p>
                            <p className={`font-semibold ${due <= 0 ? 'text-green-600' : 'text-red-600'}`}>${due.toFixed(2)}</p>
                          </div>
                        </div>
                        {unsaved && (
                          <p className="text-[11px] text-amber-700 mb-3">
                            Reflects your unsaved edits (last saved total ${savedTotal.toFixed(2)}) — click Update Invoice to save.
                          </p>
                        )}
                        {recordedPayments.length > 0 && (
                          <div className="text-xs text-gray-600 space-y-1 mb-3 bg-white rounded p-2 border border-gray-100">
                            {recordedPayments.map((p: { amount: number; method: string; date: string }, idx: number) => (
                              <div key={idx} className="flex items-center justify-between">
                                <span>{new Date(p.date).toLocaleDateString()} · {paymentMethodLabel(p.method)}</span>
                                <span className="font-medium text-gray-900">${Number(p.amount).toFixed(2)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="flex flex-wrap gap-2">
                          {due > 0 && (
                            <button
                              type="button"
                              onClick={() => { setRecordPaymentInvoice(editingInvoice); setPaymentAmount(due.toFixed(2)); setPaymentMethod('cash'); }}
                              className="text-xs font-semibold text-white bg-green-600 hover:bg-green-700 px-3 py-1.5 rounded-lg"
                              title={unsaved ? 'Records against the saved total — click Update Invoice first if you changed the lines' : undefined}
                            >
                              <DollarSign className="w-3 h-3 inline mr-1" />{paid > 0 ? 'Collect balance' : 'Mark paid'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={async () => { if (await confirmDestructive(`Close out ${editingInvoice.invoice_number}? It leaves the invoice list but keeps its history.`)) archiveInvoiceMutation.mutate({ id: editingInvoice.id, reason: due <= 0 ? 'closed' : 'void' }); }}
                            className="text-xs font-medium text-gray-700 bg-white border border-gray-200 hover:bg-gray-50 px-3 py-1.5 rounded-lg"
                          >
                            <Archive className="w-3 h-3 inline mr-1" />{due <= 0 ? 'Close out' : 'Void invoice'}
                          </button>
                          {due > 0 && editingInvoice.status !== 'draft' && (
                            <button
                              type="button"
                              onClick={() => sendInvoiceMutation.mutate(editingInvoice.id)}
                              disabled={sendInvoiceMutation.isPending}
                              className="text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 px-3 py-1.5 rounded-lg"
                            >
                              <Send className="w-3 h-3 inline mr-1" />
                              {paid > 0 ? 'Send Balance' : 'Resend Invoice'}
                            </button>
                          )}
                          {due > 0 && editingInvoice.customer_phone && (
                            <button
                              type="button"
                              onClick={() => textInvoiceMutation.mutate(editingInvoice.id)}
                              disabled={textInvoiceMutation.isPending}
                              className="text-xs font-medium text-purple-700 bg-purple-50 border border-purple-200 hover:bg-purple-100 px-3 py-1.5 rounded-lg"
                            >
                              <MessageSquare className="w-3 h-3 inline mr-1" />
                              {textInvoiceMutation.isPending && textInvoiceMutation.variables === editingInvoice.id
                                ? 'Texting…'
                                : 'Text Invoice'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Action Buttons */}
                  <div className="flex gap-3 pt-4 border-t border-gray-100">
                    <button onClick={() => { setInvoiceView('list'); resetInvoiceForm(); }} className="px-4 py-2.5 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">Cancel</button>
                    <button
                      onClick={handleSaveInvoiceDraft}
                      disabled={!invoiceForm.customer_name || !invoiceForm.customer_email || createInvoiceMutation.isPending || updateInvoiceMutation.isPending}
                      className="px-6 py-2.5 bg-gray-900 text-white text-sm font-medium rounded-lg hover:bg-gray-800 transition disabled:opacity-50"
                    >
                      {(createInvoiceMutation.isPending || updateInvoiceMutation.isPending) ? <Loader2 className="w-4 h-4 animate-spin inline mr-1" /> : null}
                      {editingInvoiceId ? 'Update Invoice' : 'Save as Draft'}
                    </button>
                    <button
                      onClick={handlePreviewInvoice}
                      disabled={!invoiceForm.customer_name || !invoiceForm.customer_email || invoiceForm.items.every(i => !i.description)}
                      className="flex items-center gap-2 px-6 py-2.5 bg-red-600 text-white text-sm font-medium rounded-lg hover:bg-red-700 transition disabled:opacity-50"
                    >
                      <Eye className="w-4 h-4" /> Preview & Send
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Invoice Preview */}
            {invoiceView === 'preview' && previewInvoice && (
              <div>
                <div className="flex items-center gap-4 mb-6">
                  <button onClick={() => setInvoiceView('create')} className="text-gray-400 hover:text-gray-600"><ArrowLeft className="w-5 h-5" /></button>
                  <h2 className="text-2xl font-display font-bold text-gray-900">Invoice Preview</h2>
                </div>

                <div className="max-w-2xl mx-auto bg-white rounded-xl border border-gray-200 overflow-hidden shadow-lg">
                  {/* Preview Header */}
                  <div className="bg-gray-900 px-8 py-6 flex items-center justify-between">
                    <img src="https://tshirtbrothers.atl1.cdn.digitaloceanspaces.com/assets/v1/tsb-logo.png" alt="T-Shirt Brothers" className="h-10" />
                    <span className="text-white text-2xl font-bold">INVOICE</span>
                  </div>

                  <div className="p-8">
                    {/* Customer & Invoice Info */}
                    <div className="flex justify-between mb-8">
                      <div>
                        <p className="text-xs text-gray-500 mb-1">Bill To:</p>
                        <p className="font-semibold text-gray-900">{previewInvoice.customer_name}</p>
                        <p className="text-sm text-gray-500">{previewInvoice.customer_email}</p>
                        {previewInvoice.customer_phone && <p className="text-sm text-gray-500">{previewInvoice.customer_phone}</p>}
                      </div>
                      <div className="text-right text-sm">
                        <p className="text-gray-500">Invoice #: <span className="font-medium text-gray-900">{editingInvoiceFull?.invoice_number || 'INV-DRAFT'}</span></p>
                        {invoiceQuoteId != null && <p className="text-gray-500">Order #: <span className="font-medium text-gray-900">{orderNumber(invoiceQuoteId)}</span></p>}
                        <p className="text-gray-500">Date: {new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</p>
                        {previewInvoice.due_date && <p className="text-gray-500">Due: {new Date(previewInvoice.due_date).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</p>}
                      </div>
                    </div>

                    {/* Mockup preview — what the customer will see at top of the invoice */}
                    {(invoiceForm.mockup_preview_url || invoiceForm.mockup_preview_url_back) && (
                      <div className="mb-6 border border-gray-200 rounded-lg overflow-hidden bg-gray-50">
                        <div className="px-3 py-1.5 text-[10px] uppercase tracking-wider text-gray-500 font-semibold border-b border-gray-200">Mockup</div>
                        <div className={`p-3 bg-white grid gap-3 ${invoiceForm.mockup_preview_url && invoiceForm.mockup_preview_url_back ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'}`}>
                          {invoiceForm.mockup_preview_url && (
                            <div className="flex flex-col items-center">
                              <img src={invoiceForm.mockup_preview_url} alt="Mockup front" className="max-h-48 w-auto object-contain" />
                              {invoiceForm.mockup_preview_url_back && <span className="mt-1 text-[10px] uppercase tracking-wider text-gray-500">Front</span>}
                            </div>
                          )}
                          {invoiceForm.mockup_preview_url_back && (
                            <div className="flex flex-col items-center">
                              <img src={invoiceForm.mockup_preview_url_back} alt="Mockup back" className="max-h-48 w-auto object-contain" />
                              <span className="mt-1 text-[10px] uppercase tracking-wider text-gray-500">Back</span>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Line Items */}
                    <table className="w-full text-sm mb-6">
                      <thead>
                        <tr className="border-b-2 border-gray-200">
                          <th className="text-left py-2 font-semibold text-gray-600">Description</th>
                          <th className="text-center py-2 font-semibold text-gray-600">Qty</th>
                          <th className="text-right py-2 font-semibold text-gray-600">Unit Price</th>
                          <th className="text-right py-2 font-semibold text-gray-600">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previewInvoice.items.filter(i => i.description).map((item, idx) => {
                          const variant = [item.color, item.size].filter(Boolean).join(' · ');
                          return (
                            <tr key={idx} className="border-b border-gray-100">
                              <td className="py-3 text-gray-900">
                                {item.description}
                                {variant && <div className="text-xs text-gray-500 mt-0.5">{variant}</div>}
                              </td>
                              <td className="py-3 text-center text-gray-600">{item.quantity}</td>
                              <td className="py-3 text-right text-gray-600">${item.unit_price.toFixed(2)}</td>
                              <td className="py-3 text-right font-medium text-gray-900">${(item.quantity * item.unit_price).toFixed(2)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>

                    {/* Totals */}
                    <div className="ml-auto w-64 space-y-1">
                      <div className="flex justify-between text-sm"><span className="text-gray-500">Subtotal</span><span className="text-gray-900">${previewInvoice.subtotal.toFixed(2)}</span></div>
                      {previewInvoice.tax > 0 && <div className="flex justify-between text-sm"><span className="text-gray-500">Tax</span><span className="text-gray-900">${previewInvoice.tax.toFixed(2)}</span></div>}
                      {previewInvoice.shipping > 0 && <div className="flex justify-between text-sm"><span className="text-gray-500">Shipping</span><span className="text-gray-900">${previewInvoice.shipping.toFixed(2)}</span></div>}
                      {previewInvoice.discount > 0 && <div className="flex justify-between text-sm"><span className="text-gray-500">Discount</span><span className="text-green-600">-${previewInvoice.discount.toFixed(2)}</span></div>}
                      <div className="border-t-2 border-gray-900 pt-2 flex justify-between">
                        <span className="font-bold text-gray-900">Total</span>
                        <span className="text-xl font-bold text-gray-900">${previewInvoice.total.toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between text-sm"><span className="text-red-600 font-semibold">Amount Due</span><span className="text-red-600 font-bold text-lg">${previewInvoice.total.toFixed(2)}</span></div>
                    </div>

                    {previewInvoice.notes && (
                      <div className="mt-6 bg-green-50 border-l-4 border-green-500 p-4 rounded-r-lg">
                        <p className="text-xs font-semibold text-green-800">Notes</p>
                        <p className="text-sm text-green-700 mt-1">{previewInvoice.notes}</p>
                      </div>
                    )}

                    {/* Pay Now placeholder */}
                    <div className="mt-8 text-center">
                      <div className="inline-block bg-red-600 text-white px-12 py-3 rounded-lg font-bold text-base">Pay Now</div>
                      <p className="text-xs text-gray-400 mt-2">Customer will receive this button linked to Stripe Checkout</p>
                    </div>
                  </div>

                  {/* Footer */}
                  <div className="bg-gray-50 border-t border-gray-200 px-8 py-4 text-center">
                    <p className="text-xs text-gray-500">T-Shirt Brothers -- Custom Apparel & Screen Printing</p>
                    <p className="text-xs text-gray-500">Phone: (555) 123-4567 | Email: info@tshirtbrothers.com</p>
                    <p className="text-xs text-gray-400">123 Print Ave, Dallas TX 75001</p>
                  </div>
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap justify-center gap-3 mt-6">
                  <button onClick={() => setInvoiceView('create')} className="px-6 py-2.5 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
                    Edit
                  </button>
                  <div className="flex items-stretch rounded-lg overflow-hidden border border-green-700">
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                      aria-label="How the customer paid"
                      className="bg-green-50 text-green-900 text-sm px-2 border-r border-green-700 focus:outline-none"
                    >
                      {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                    </select>
                    <button
                      onClick={handleSaveAndMarkPaid}
                      disabled={createInvoiceMutation.isPending || sendInvoiceMutation.isPending || recordPaymentMutation.isPending}
                      title="Use this when the customer has already paid. Records the payment and emails a receipt."
                      className="flex items-center gap-2 px-6 py-2.5 bg-green-600 text-white text-sm font-medium hover:bg-green-700 transition disabled:opacity-50"
                    >
                      {(createInvoiceMutation.isPending || recordPaymentMutation.isPending) ? <Loader2 className="w-4 h-4 animate-spin" /> : <DollarSign className="w-4 h-4" />}
                      Save & Mark Paid
                    </button>
                  </div>
                  <button
                    onClick={handleSendPreviewedInvoice}
                    disabled={createInvoiceMutation.isPending || sendInvoiceMutation.isPending}
                    className="flex items-center gap-2 px-8 py-2.5 bg-red-600 text-white text-sm font-medium rounded-lg hover:bg-red-700 transition disabled:opacity-50"
                  >
                    {(createInvoiceMutation.isPending || sendInvoiceMutation.isPending) ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    Send to Customer
                  </button>
                </div>
              </div>
            )}

            {/* Product Color/Size Configurator (for invoice line items) */}
            {productConfig && (() => {
              // Real size run from S&S when we have it (a cap shows One
              // Size, not XS-5XL); the garment grid is only a fallback.
              const STANDARD_SIZES = productConfig.sizes.length > 0
                ? productConfig.sizes
                : ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'];
              const totalQty = Object.values(productConfig.sizeQtys).reduce((s, v) => s + (parseInt(v, 10) || 0), 0);
              return (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                  <div className="bg-white rounded-2xl max-w-lg w-full max-h-[90vh] overflow-auto">
                    <div className="px-6 py-4 border-b flex items-center justify-between sticky top-0 bg-white">
                      <h3 className="font-display font-semibold text-gray-900">Configure {productConfig.product.name}</h3>
                      <button onClick={() => setProductConfig(null)} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
                    </div>
                    <div className="p-6 space-y-4">
                      <p className="text-xs text-gray-500">Pick a color and enter quantities per size. One invoice line will be created per size with qty &gt; 0.</p>

                      {productConfig.colorNames.length > 0 ? (
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">Color</label>
                          <select
                            value={productConfig.color}
                            onChange={(e) => {
                              const c = e.target.value;
                              setProductConfig((p) => p ? { ...p, color: c, sizeCosts: null } : p);
                              loadConfiguratorSizeCosts(productConfig.product, c);
                            }}
                            className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
                          >
                            {productConfig.colorNames.map((c) => (
                              <option key={c} value={c}>{c}</option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">Color (free text)</label>
                          <input
                            type="text"
                            value={productConfig.color}
                            onChange={(e) => setProductConfig((p) => p ? { ...p, color: e.target.value } : p)}
                            placeholder="e.g. Black"
                            className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
                          />
                        </div>
                      )}

                      <div>
                        <label className="block text-xs text-gray-500 mb-2">Sizes & Quantities</label>
                        <div className="grid grid-cols-3 gap-2">
                          {STANDARD_SIZES.map((sz) => {
                            const szCost = configCostForSize(productConfig, sz);
                            const szSell = configSellForSize(productConfig, sz);
                            return (
                            <label key={sz} className="px-2 py-1.5 border border-gray-200 rounded-lg">
                              <span className="flex items-center gap-2">
                                <span className="text-xs font-semibold text-gray-700 w-8">{sz}</span>
                                <input
                                  type="number"
                                  min={0}
                                  value={productConfig.sizeQtys[sz] || ''}
                                  onChange={(e) => setProductConfig((p) => p ? { ...p, sizeQtys: { ...p.sizeQtys, [sz]: e.target.value } } : p)}
                                  className="flex-1 min-w-0 px-1 py-0.5 text-sm text-right border-0 focus:outline-none"
                                  placeholder="0"
                                />
                              </span>
                              {productConfig.sizeCosts && (
                                <span className="block text-[10px] text-right text-gray-400">
                                  cost ${szCost.toFixed(2)} · <span className="text-green-700 font-semibold">${szSell.toFixed(2)}</span>
                                </span>
                              )}
                            </label>
                            );
                          })}
                        </div>
                      </div>

                      <div className="bg-gray-50 rounded-lg p-3 text-xs text-gray-700">
                        {(() => {
                          let blanks = 0; let sell = 0;
                          for (const sz of STANDARD_SIZES) {
                            const q = parseInt(productConfig.sizeQtys[sz] || '0', 10) || 0;
                            blanks += q * configCostForSize(productConfig, sz);
                            sell += q * configSellForSize(productConfig, sz);
                          }
                          return (
                            <>
                              Total qty <span className="font-semibold">{totalQty}</span> ·
                              Blanks <span className="font-semibold">${blanks.toFixed(2)}</span> ·
                              Sell <span className="font-semibold text-green-700">${sell.toFixed(2)}</span>
                              {productConfig.sizeCosts ? <span className="text-gray-400"> (live S&amp;S + standard markup)</span> : null}
                            </>
                          );
                        })()}
                      </div>

                      <div className="flex gap-3">
                        <button onClick={() => setProductConfig(null)} className="flex-1 px-4 py-2.5 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
                        <button
                          disabled={totalQty === 0}
                          onClick={() => {
                            const { product, weightOz, color, sizeQtys, replaceIdx } = productConfig;
                            // One invoice line per size that has a qty > 0
                            const newItems: InvoiceItem[] = [];
                            for (const sz of STANDARD_SIZES) {
                              const qty = parseInt(sizeQtys[sz] || '0', 10);
                              if (qty > 0) {
                                newItems.push({
                                  description: `${product.name} (${product.brand})`,
                                  color: color || undefined,
                                  size: sz,
                                  quantity: qty,
                                  cost: configCostForSize(productConfig, sz),
                                  unit_price: configSellForSize(productConfig, sz),
                                  ...(weightOz ? { weight_oz: weightOz } : {}),
                                });
                              }
                            }
                            if (newItems.length === 0) return;
                            setInvoiceForm((p) => {
                              // Came from a line's Description autocomplete:
                              // the configured rows replace that line.
                              if (replaceIdx != null && replaceIdx < p.items.length) {
                                const items = [...p.items];
                                items.splice(replaceIdx, 1, ...newItems);
                                return { ...p, items };
                              }
                              // If the only existing item is the placeholder empty row, replace it
                              const hasPlaceholder = p.items.length === 1 && !p.items[0]!.description && (!p.items[0]!.unit_price || p.items[0]!.unit_price === 0);
                              return { ...p, items: hasPlaceholder ? newItems : [...p.items, ...newItems] };
                            });
                            setProductConfig(null);
                          }}
                          className="flex-1 px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-medium disabled:opacity-50"
                        >
                          Add {totalQty || ''} Item{totalQty === 1 ? '' : 's'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Record Payment Modal */}
            {recordPaymentInvoice && (
              <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                <div className="bg-white rounded-2xl max-w-md w-full">
                  <div className="border-b border-gray-200 px-6 py-4 flex items-center justify-between">
                    <h3 className="font-display font-semibold text-gray-900">{Number(recordPaymentInvoice.amount_paid) > 0 ? 'Collect Balance' : 'Mark Paid'}</h3>
                    <button onClick={() => setRecordPaymentInvoice(null)} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
                  </div>
                  <div className="p-6 space-y-4">
                    <div className="bg-gray-50 rounded-lg p-3 text-sm">
                      <p className="font-medium text-gray-900">{recordPaymentInvoice.invoice_number}</p>
                      <p className="text-gray-500">{recordPaymentInvoice.customer_name} · Total ${Number(recordPaymentInvoice.total).toFixed(2)}{Number(recordPaymentInvoice.amount_paid) > 0 ? ` · Paid $${Number(recordPaymentInvoice.amount_paid).toFixed(2)}` : ''} · Due ${Math.max(0, Number(recordPaymentInvoice.total) - Number(recordPaymentInvoice.amount_paid || 0)).toFixed(2)}</p>
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">Amount</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">$</span>
                        <input type="number" step="0.01" min="0" value={paymentAmount} onChange={e => setPaymentAmount(e.target.value)} className="w-full pl-7 pr-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-red-500" />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">Paid by</label>
                      <div className="flex flex-wrap gap-1.5">
                        {PAYMENT_METHODS.map((m) => (
                          <button
                            key={m.value}
                            type="button"
                            onClick={() => setPaymentMethod(m.value)}
                            className={`px-3 py-1.5 rounded-full text-xs font-medium border transition ${paymentMethod === m.value ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200 hover:border-gray-400'}`}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    {Number(paymentAmount) > Math.max(0, Number(recordPaymentInvoice.total) - Number(recordPaymentInvoice.amount_paid || 0)) + 0.01 && (
                      <label className="flex gap-2 items-start bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-900">
                        <input type="checkbox" checked={allowOverpay} onChange={e => setAllowOverpay(e.target.checked)} className="mt-0.5" />
                        <span>
                          This is more than the ${Math.max(0, Number(recordPaymentInvoice.total) - Number(recordPaymentInvoice.amount_paid || 0)).toFixed(2)} still due.
                          Check that it wasn't already recorded when it cleared Stripe, then tick to record it anyway.
                        </span>
                      </label>
                    )}
                    <div className="flex gap-3 pt-2">
                      <button onClick={() => { setRecordPaymentInvoice(null); setAllowOverpay(false); }} className="flex-1 px-4 py-2.5 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">Cancel</button>
                      <button
                        onClick={() => {
                          if (!paymentAmount || Number(paymentAmount) <= 0) return;
                          recordPaymentMutation.mutate({ id: recordPaymentInvoice.id, amount: Number(paymentAmount), method: paymentMethod, overpay_ok: allowOverpay });
                        }}
                        disabled={recordPaymentMutation.isPending || !paymentAmount || Number(paymentAmount) <= 0}
                        className="flex-1 flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700 text-white px-4 py-2.5 rounded-lg text-sm font-medium transition disabled:opacity-50"
                      >
                        {recordPaymentMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <DollarSign className="w-4 h-4" />}
                        {Math.abs(Number(paymentAmount) - Math.max(0, Number(recordPaymentInvoice.total) - Number(recordPaymentInvoice.amount_paid || 0))) < 0.005 ? 'Mark Paid in Full' : 'Record Payment'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {quickBillOpen && (
          <QuickBillModal
            customers={customers}
            onClose={() => setQuickBillOpen(false)}
            onDone={(inv, what) => {
              setQuickBillOpen(false);
              queryClient.invalidateQueries({ queryKey: ['admin', 'invoices'] });
              queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
              queryClient.invalidateQueries({ queryKey: ['admin', 'orders'] });
              toast(what === 'paid'
                ? `${inv.invoice_number} paid in full — receipt ${inv.customer_email ? 'emailed' : 'ready to print'}`
                : what === 'paid_receipt_failed'
                  ? `${inv.invoice_number} paid in full and recorded`
                : what === 'texted'
                  ? `${inv.invoice_number} texted to ${inv.customer_phone}`
                  : what === 'emailed'
                    ? `${inv.invoice_number} emailed to ${inv.customer_email}`
                    : `${inv.invoice_number} saved as a draft`);
            }}
            onOpenInvoice={(inv) => { setQuickBillOpen(false); setActiveSection('invoices'); openInvoiceEditor(inv); }}
            toast={toast}
          />
        )}

        {/* Settings Section */}
        {activeSection === 'blog' && (
          <div>
            {blogView === 'ai' ? (
              <div>
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl md:text-2xl font-display font-bold text-gray-900">Write with AI</h2>
                  <button onClick={() => { setBlogView('list'); setAiBlogResult(null); }} className="text-sm text-gray-500 hover:text-gray-700">← Back to Posts</button>
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {/* Input form */}
                  <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
                    <div>
                      <label className="text-sm font-medium text-gray-700 block mb-1">Topic</label>
                      <input type="text" value={aiBlogForm.topic} onChange={e => setAiBlogForm(p => ({ ...p, topic: e.target.value }))} placeholder="e.g. How to choose the right t-shirt for screen printing" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500" style={{ fontSize: '16px' }} />
                    </div>
                    <div>
                      <label className="text-sm font-medium text-gray-700 block mb-1">Target Keywords (comma-separated)</label>
                      <input type="text" value={aiBlogForm.keywords} onChange={e => setAiBlogForm(p => ({ ...p, keywords: e.target.value }))} placeholder="e.g. custom t-shirts, screen printing, DTF" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500" style={{ fontSize: '16px' }} />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-sm font-medium text-gray-700 block mb-1">Tone</label>
                        <select value={aiBlogForm.tone} onChange={e => setAiBlogForm(p => ({ ...p, tone: e.target.value }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500" style={{ fontSize: '16px' }}>
                          <option value="educational">Educational</option>
                          <option value="promotional">Promotional</option>
                          <option value="how-to">How-To Guide</option>
                          <option value="casual">Casual / Conversational</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-sm font-medium text-gray-700 block mb-1">Length</label>
                        <select value={aiBlogForm.length} onChange={e => setAiBlogForm(p => ({ ...p, length: e.target.value }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500" style={{ fontSize: '16px' }}>
                          <option value="short">Short (~400 words)</option>
                          <option value="medium">Medium (~800 words)</option>
                          <option value="long">Long (~1500 words)</option>
                        </select>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={aiBlogLoading || !aiBlogForm.topic.trim()}
                      onClick={async () => {
                        setAiBlogLoading(true);
                        setAiBlogResult(null);
                        try {
                          const token = localStorage.getItem('tsb_token');
                          const res = await fetch('/api/deepseek/generate-blog-post', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
                            body: JSON.stringify(aiBlogForm),
                          });
                          if (!res.ok) throw new Error('Failed');
                          const data = await res.json();
                          setAiBlogResult(data);
                          blogPostsQuery.refetch();
                        } catch {
                          alert('Blog generation failed. Please try again.');
                        } finally {
                          setAiBlogLoading(false);
                        }
                      }}
                      className="w-full bg-orange-500 hover:bg-orange-600 text-white font-semibold py-3 rounded-lg transition disabled:bg-gray-300"
                    >
                      {aiBlogLoading ? 'Writing...' : '✨ Generate Blog Post'}
                    </button>
                  </div>

                  {/* Results */}
                  <div className="bg-white rounded-xl border border-gray-200 p-5">
                    {!aiBlogResult && !aiBlogLoading && (
                      <div className="flex items-center justify-center h-64 text-gray-400 text-sm text-center">
                        Enter a topic and click "Generate Blog Post".<br />The AI will write a full SEO-optimized article and save it as a draft.
                      </div>
                    )}
                    {aiBlogLoading && (
                      <div className="flex items-center justify-center h-64 text-gray-500">
                        <Loader2 className="w-6 h-6 animate-spin mr-2" /> Writing your blog post...
                      </div>
                    )}
                    {aiBlogResult && (
                      <div className="space-y-4">
                        <div>
                          <p className="text-xs font-semibold text-gray-400 uppercase">Title</p>
                          <p className="text-lg font-bold text-gray-900">{aiBlogResult.title}</p>
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-gray-400 uppercase">Meta Description</p>
                          <p className="text-sm text-gray-600">{aiBlogResult.meta_description}</p>
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-gray-400 uppercase">Slug</p>
                          <p className="text-sm text-gray-500 font-mono">/blog/{aiBlogResult.slug_suggestion}</p>
                        </div>
                        {aiBlogResult.outline && (
                          <div>
                            <p className="text-xs font-semibold text-gray-400 uppercase mb-1">Outline</p>
                            <ul className="text-sm text-gray-600 space-y-1">
                              {aiBlogResult.outline.map((s, i) => <li key={i} className="flex gap-2"><span className="text-orange-500 font-bold">{i + 1}.</span> {s}</li>)}
                            </ul>
                          </div>
                        )}
                        <div>
                          <p className="text-xs font-semibold text-gray-400 uppercase mb-1">Preview</p>
                          <div className="border border-gray-200 rounded-lg p-4 max-h-80 overflow-y-auto prose prose-sm" dangerouslySetInnerHTML={{ __html: aiBlogResult.full_html_content || '' }} />
                        </div>
                        {aiBlogResult.saved && (
                          <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-center">
                            <p className="text-sm text-green-700 font-medium">✅ Saved as draft!</p>
                            <p className="text-xs text-green-600 mt-1">Go to Blog → find "{aiBlogResult.saved.title}" → edit and publish when ready.</p>
                          </div>
                        )}
                        <button
                          onClick={() => { setBlogView('list'); setAiBlogResult(null); }}
                          className="w-full bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium py-2 rounded-lg text-sm"
                        >
                          ← Back to Blog Posts
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : blogView === 'list' ? (
              <>
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-2xl font-display font-bold text-gray-900">Blog Posts</h2>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setBlogView('ai')}
                      className="flex items-center gap-2 bg-orange-500 hover:bg-orange-600 text-white px-4 py-2.5 rounded-lg text-sm font-medium transition"
                    >
                      <Sparkles className="w-4 h-4" />
                      Write with AI
                    </button>
                    <button
                      onClick={() => { resetBlogForm(); setBlogView('editor'); }}
                      className="flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white px-4 py-2.5 rounded-lg text-sm font-medium transition"
                    >
                      <Plus className="w-4 h-4" />
                      New Post
                    </button>
                  </div>
                </div>

                {blogPostsQuery.isLoading && (
                  <div className="flex justify-center py-12">
                    <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
                  </div>
                )}

                {blogPostsQuery.data && blogPostsQuery.data.length === 0 && (
                  <div className="text-center py-12 bg-white rounded-xl border border-gray-200">
                    <PenSquare className="w-10 h-10 text-gray-300 mx-auto mb-3" />
                    <p className="text-gray-500">No blog posts yet. Create your first one!</p>
                  </div>
                )}

                {blogPostsQuery.data && blogPostsQuery.data.length > 0 && (
                  <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-gray-50 text-left text-gray-500">
                          <th className="px-4 py-3 font-medium">Title</th>
                          <th className="px-4 py-3 font-medium">Status</th>
                          <th className="px-4 py-3 font-medium">Date</th>
                          <th className="px-4 py-3 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {blogPostsQuery.data.map((post: BlogPost) => (
                          <tr key={post.id} className="hover:bg-gray-50">
                            <td className="px-4 py-3 font-medium text-gray-900 max-w-xs truncate">{post.title}</td>
                            <td className="px-4 py-3">
                              <StatusBadge status={post.status} />
                            </td>
                            <td className="px-4 py-3 text-gray-500">
                              {post.published_at
                                ? new Date(post.published_at).toLocaleDateString()
                                : new Date(post.created_at).toLocaleDateString()}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  onClick={() => handleEditPost(post)}
                                  className="p-1.5 text-gray-400 hover:text-blue-600 transition"
                                  title="Edit"
                                >
                                  <Edit3 className="w-4 h-4" />
                                </button>
                                {post.status === 'draft' && (
                                  <button
                                    onClick={() => publishBlogMutation.mutate(post.id)}
                                    className="px-2.5 py-1 text-xs font-medium bg-green-50 text-green-700 rounded-md hover:bg-green-100 transition"
                                  >
                                    Publish
                                  </button>
                                )}
                                <button
                                  disabled={igLoading}
                                  onClick={async () => {
                                    setIgLoading(true);
                                    try {
                                      const token = localStorage.getItem('tsb_token');
                                      const res = await fetch('/api/deepseek/generate-instagram', {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
                                        body: JSON.stringify({ title: post.title, content: post.content || '', topic: post.title }),
                                      });
                                      if (res.ok) setIgPost(await res.json());
                                      else alert('Failed to generate Instagram post');
                                    } catch { alert('Failed'); } finally { setIgLoading(false); }
                                  }}
                                  className="px-2.5 py-1 text-xs font-medium bg-pink-50 text-pink-700 rounded-md hover:bg-pink-100 transition disabled:opacity-50"
                                  title="Generate Instagram Post"
                                >
                                  {igLoading ? '...' : '📸 IG'}
                                </button>
                                <button
                                  onClick={() => {
                                    if (confirm('Delete this post?')) deleteBlogMutation.mutate(post.id);
                                  }}
                                  className="p-1.5 text-gray-400 hover:text-red-600 transition"
                                  title="Delete"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            ) : (
              <div>
                <button
                  onClick={() => { setBlogView('list'); resetBlogForm(); }}
                  className="flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-700 transition mb-6"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Back to Posts
                </button>

                <h2 className="text-2xl font-display font-bold text-gray-900 mb-6">
                  {editingPost ? 'Edit Post' : 'New Post'}
                </h2>

                <div className="space-y-5">
                  {/* Title */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Title</label>
                    <input
                      value={blogForm.title}
                      onChange={(e) => handleBlogTitleChange(e.target.value)}
                      placeholder="Post title..."
                      className="w-full border border-gray-200 rounded-lg px-4 py-3 text-lg font-display font-bold focus:outline-none focus:ring-2 focus:ring-red-500"
                    />
                  </div>

                  {/* Slug */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Slug</label>
                    <input
                      value={blogForm.slug}
                      onChange={(e) => setBlogForm(prev => ({ ...prev, slug: e.target.value }))}
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-red-500"
                    />
                  </div>

                  {/* Excerpt */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Excerpt</label>
                    <textarea
                      value={blogForm.excerpt}
                      onChange={(e) => setBlogForm(prev => ({ ...prev, excerpt: e.target.value }))}
                      rows={3}
                      placeholder="Brief summary of the post..."
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                    />
                  </div>

                  {/* Cover Image */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Cover Image URL</label>
                    <input
                      value={blogForm.cover_image}
                      onChange={(e) => setBlogForm(prev => ({ ...prev, cover_image: e.target.value }))}
                      placeholder="https://..."
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                    />
                    {blogForm.cover_image && (
                      <img src={blogForm.cover_image} alt="Cover preview" className="mt-2 h-32 object-cover rounded-lg" />
                    )}
                  </div>

                  {/* Tags */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Tags (comma separated)</label>
                    <input
                      value={blogForm.tags}
                      onChange={(e) => setBlogForm(prev => ({ ...prev, tags: e.target.value }))}
                      placeholder="screen printing, tips, guides"
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                    />
                  </div>

                  {/* Content */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Content (HTML)</label>
                    <textarea
                      value={blogForm.content}
                      onChange={(e) => setBlogForm(prev => ({ ...prev, content: e.target.value }))}
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm font-mono min-h-[400px] focus:outline-none focus:ring-2 focus:ring-red-500"
                      placeholder="<h2>Your post content here...</h2><p>Write HTML content...</p>"
                    />
                  </div>

                  {/* Meta fields */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Meta Title</label>
                      <input
                        value={blogForm.meta_title}
                        onChange={(e) => setBlogForm(prev => ({ ...prev, meta_title: e.target.value }))}
                        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Meta Description</label>
                      <input
                        value={blogForm.meta_description}
                        onChange={(e) => setBlogForm(prev => ({ ...prev, meta_description: e.target.value }))}
                        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                      />
                    </div>
                  </div>

                  {/* Action buttons */}
                  <div className="flex items-center gap-3 pt-4 border-t border-gray-200">
                    <button
                      onClick={() => handleSaveBlogPost('draft')}
                      disabled={!blogForm.title || createBlogMutation.isPending || updateBlogMutation.isPending}
                      className="px-5 py-2.5 bg-gray-100 text-gray-700 text-sm font-medium rounded-lg hover:bg-gray-200 transition disabled:opacity-50"
                    >
                      {(createBlogMutation.isPending || updateBlogMutation.isPending) ? 'Saving...' : 'Save Draft'}
                    </button>
                    <button
                      onClick={() => handleSaveBlogPost('published')}
                      disabled={!blogForm.title || createBlogMutation.isPending || updateBlogMutation.isPending}
                      className="px-5 py-2.5 bg-green-600 text-white text-sm font-medium rounded-lg hover:bg-green-700 transition disabled:opacity-50"
                    >
                      Publish
                    </button>
                    {blogForm.slug && (
                      <a
                        href={`/blog/${blogForm.slug}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1.5 px-5 py-2.5 text-sm font-medium text-blue-600 hover:text-blue-700 transition"
                      >
                        <ExternalLink className="w-4 h-4" />
                        Preview
                      </a>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        
        
        {/* Instagram Post Preview Modal */}
        {igPost && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setIgPost(null)}>
            <div className="bg-white rounded-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-2xl" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between px-5 py-4 border-b">
                <h3 className="font-semibold text-gray-900">📸 Instagram Post Ready</h3>
                <button onClick={() => setIgPost(null)} className="text-gray-400 hover:text-gray-700"><X className="h-5 w-5" /></button>
              </div>
              <div className="p-5 space-y-4">
                {igPost.image_url && (
                  <div>
                    <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Generated Image</p>
                    <img src={igPost.image_url} alt="IG Post" className="w-full rounded-xl border" />
                    <a href={igPost.image_url} download="instagram-post.png" target="_blank" rel="noreferrer"
                      className="mt-2 block text-center text-xs font-medium text-blue-600 hover:underline">
                      ⬇️ Download Image
                    </a>
                  </div>
                )}
                <div>
                  <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Caption</p>
                  <div className="bg-gray-50 rounded-lg p-3 text-sm text-gray-800 whitespace-pre-wrap">{igPost.caption}</div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Hashtags</p>
                  <div className="bg-blue-50 rounded-lg p-3 text-xs text-blue-700 break-words">{igPost.hashtags}</div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Full Post (copy this)</p>
                  <div className="bg-gray-50 rounded-lg p-3 text-sm text-gray-800 whitespace-pre-wrap border-2 border-dashed border-gray-200">{igPost.full_post}</div>
                  <button
                    onClick={() => { navigator.clipboard.writeText(igPost.full_post || ''); alert('Copied to clipboard!'); }}
                    className="mt-2 w-full bg-pink-500 hover:bg-pink-600 text-white font-bold py-3 rounded-xl text-sm transition"
                  >
                    📋 Copy Full Post to Clipboard
                  </button>
                </div>
                <p className="text-[10px] text-gray-400 text-center">
                  Open Instagram on your phone → New Post → paste the caption → upload the image → post!
                </p>
              </div>
            </div>
          </div>
        )}

        {activeSection === 'art-library' && (
          <ArtLibraryAdmin />
        )}

        {activeSection === 'shelf-stock' && (
          <ShelfStockAdmin />
        )}

        {activeSection === 'workspace' && (
          <DesignWorkspace
            initialImage={artLibraryImage}
            saveBackTarget={artLibraryTarget}
            onConsumed={() => setArtLibraryImage(null)}
            onSaveBack={async (cleanedUrl) => {
              if (!artLibraryTarget) return;
              try {
                if (artLibraryTarget.type === 'quote') {
                  const res = await fetch(`/api/quotes/admin/${artLibraryTarget.id}/design-url`, {
                    method: 'PATCH',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
                    body: JSON.stringify({ design_url: cleanedUrl }),
                  });
                  if (!res.ok) { toast('Save back failed', 'error'); return; }
                  toast(`Cleaned image attached to ${artLibraryTarget.label}`);
                  queryClient.invalidateQueries({ queryKey: ['admin', 'customer-designs'] });
                  queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                  setArtLibraryTarget(null);
                  setActiveSection('quotes');
                  setHighlightedQuoteId(String(artLibraryTarget.id));
                }
              } catch {
                toast('Network error saving back', 'error');
              }
            }}
          />
        )}

        {activeSection === 'promotions' && (
          <div>
            <h2 className="text-xl md:text-2xl font-display font-bold text-gray-900 mb-6">Promotions</h2>
            <PromoManager />
          </div>
        )}


        {activeSection === 'gangsheet' && (
          <div>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4 sm:mb-6">
              <h2 className="text-xl md:text-2xl font-display font-bold text-gray-900">Gang Sheets</h2>
              <Link to="/admin/gangsheet" className="flex items-center gap-2 px-4 py-2 bg-orange-500 text-white text-sm font-medium rounded-lg hover:bg-orange-600 transition">
                <Plus className="w-4 h-4" /> New Gang Sheet
              </Link>
            </div>
            <GangSheetList />
          </div>
        )}

        {activeSection === 'instant-quote-pricing' && (
          <InstantQuotePricingAdmin />
        )}

        {activeSection === 'pricing' && (
          <div>
            <h2 className="text-xl md:text-2xl font-display font-bold text-gray-900 mb-6">AI Pricing Assistant</h2>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Input form */}
              <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
                <h3 className="font-semibold text-gray-900">Quote Parameters</h3>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-sm font-medium text-gray-700 block mb-1">Brand</label>
                    <select value={pricingForm.brand} onChange={e => setPricingForm(p => ({ ...p, brand: e.target.value }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" style={{ fontSize: '16px' }}>
                      <option value="gildan">Gildan</option>
                      <option value="bella-canvas">Bella+Canvas</option>
                      <option value="next-level">Next Level</option>
                      <option value="comfort-colors">Comfort Colors</option>
                      <option value="champion">Champion</option>
                      <option value="hanes">Hanes</option>
                      <option value="nike">Nike</option>
                      <option value="adidas">Adidas</option>
                      <option value="under-armour">Under Armour</option>
                      <option value="carhartt">Carhartt</option>
                      <option value="port-authority">Port Authority</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-gray-700 block mb-1">Product Type</label>
                    <select value={pricingForm.product_type} onChange={e => setPricingForm(p => ({ ...p, product_type: e.target.value }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" style={{ fontSize: '16px' }}>
                      <option value="t-shirt">T-Shirt</option>
                      <option value="premium-tee">Premium Tee</option>
                      <option value="hoodie">Hoodie</option>
                      <option value="crewneck-sweatshirt">Crewneck Sweatshirt</option>
                      <option value="tank-top">Tank Top</option>
                      <option value="polo">Polo</option>
                      <option value="long-sleeve">Long Sleeve</option>
                      <option value="jersey">Jersey</option>
                      <option value="jacket">Jacket</option>
                      <option value="hat">Hat</option>
                      <option value="towel">Towel</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-sm font-medium text-gray-700 block mb-1">Quantity</label>
                    <input type="number" min={1} value={pricingForm.quantity} onChange={e => setPricingForm(p => ({ ...p, quantity: Number(e.target.value) || 1 }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" style={{ fontSize: '16px' }} />
                  </div>
                  <div>
                    <label className="text-sm font-medium text-gray-700 block mb-1">Print Method</label>
                    <select value={pricingForm.print_method} onChange={e => setPricingForm(p => ({ ...p, print_method: e.target.value }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" style={{ fontSize: '16px' }}>
                      <option value="screen-print">Screen Print</option>
                      <option value="dtf">DTF Transfer</option>
                      <option value="sublimation">Sublimation</option>
                      <option value="vinyl">Vinyl</option>
                      <option value="embroidery">Embroidery</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-sm font-medium text-gray-700 block mb-1">Print Areas</label>
                    <select value={pricingForm.print_areas} onChange={e => setPricingForm(p => ({ ...p, print_areas: Number(e.target.value) }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" style={{ fontSize: '16px' }}>
                      <option value={1}>1 (Front only)</option>
                      <option value={2}>2 (Front + Back)</option>
                      <option value={3}>3 (+ Sleeve)</option>
                      <option value={4}>4 (All areas)</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-gray-700 block mb-1">Colors in Design</label>
                    <select value={pricingForm.colors_in_design} onChange={e => setPricingForm(p => ({ ...p, colors_in_design: Number(e.target.value) }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" style={{ fontSize: '16px' }}>
                      {[1,2,3,4,5,6].map(n => <option key={n} value={n}>{n} color{n > 1 ? 's' : ''}</option>)}
                      <option value={99}>Full color (DTF/sublimation)</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-700 block mb-1">Design/Image Size</label>
                  <select value={pricingForm.design_size} onChange={e => setPricingForm(p => ({ ...p, design_size: e.target.value }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" style={{ fontSize: '16px' }}>
                    <option value="left-chest">Left Chest (4" x 4")</option>
                    <option value="standard">Standard (10" x 12")</option>
                    <option value="oversized">Oversized (14" x 16")</option>
                    <option value="full-front">Full Front (edge to edge)</option>
                    <option value="full-back">Full Back (edge to edge)</option>
                    <option value="sleeve">Sleeve (3" x 10")</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-sm font-medium text-gray-700 block mb-1">Deadline (days)</label>
                    <input type="number" min={1} value={pricingForm.deadline_days} onChange={e => setPricingForm(p => ({ ...p, deadline_days: Number(e.target.value) || 14 }))} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500" style={{ fontSize: '16px' }} />
                  </div>
                  <div className="flex items-end pb-1">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={pricingForm.is_rush} onChange={e => setPricingForm(p => ({ ...p, is_rush: e.target.checked }))} className="w-4 h-4 accent-red-600" />
                      <span className="text-sm font-medium text-gray-700">Rush Order (+50%)</span>
                    </label>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={pricingLoading}
                  onClick={async () => {
                    setPricingLoading(true);
                    setPricingResult(null);
                    try {
                      const token = localStorage.getItem('tsb_token');
                      const res = await fetch('/api/deepseek/suggest-price', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
                        body: JSON.stringify(pricingForm),
                      });
                      if (!res.ok) throw new Error('Failed');
                      const data = await res.json();
                      setPricingResult(data);
                    } catch {
                      alert('Pricing suggestion failed. Please try again.');
                    } finally {
                      setPricingLoading(false);
                    }
                  }}
                  className="w-full bg-red-600 hover:bg-red-700 text-white font-semibold py-3 rounded-lg transition disabled:bg-gray-300"
                >
                  {pricingLoading ? 'Calculating...' : 'Get AI Price Suggestion'}
                </button>
              </div>

              {/* Results */}
              <div className="bg-white rounded-xl border border-gray-200 p-5">
                {!pricingResult && !pricingLoading && (
                  <div className="flex items-center justify-center h-full text-gray-400 text-sm">
                    Fill in the form and click "Get AI Price Suggestion" to see results
                  </div>
                )}
                {pricingLoading && (
                  <div className="flex items-center justify-center h-full text-gray-500">
                    <Loader2 className="w-6 h-6 animate-spin mr-2" /> Analyzing pricing...
                  </div>
                )}
                {pricingResult && (
                  <div className="space-y-5">
                    {/* Suggested price */}
                    <div className="text-center py-4 bg-green-50 rounded-xl">
                      <p className="text-sm text-green-700 font-medium">Suggested Price Per Unit</p>
                      <p className="text-4xl font-bold text-green-700 mt-1">${pricingResult.suggested_price?.toFixed(2)}</p>
                      <p className="text-xs text-green-600 mt-1">
                        Total: ${((pricingResult.suggested_price || 0) * pricingForm.quantity).toFixed(2)} for {pricingForm.quantity} units
                      </p>
                    </div>

                    {/* Deterministic DTF gang-sheet cost (only when DTF) */}
                    {pricingForm.print_method === 'dtf' && (() => {
                      const sizeMap: Record<string, [number, number]> = {
                        'left-chest': [4, 4],
                        'standard': [10, 12],
                        'oversized': [14, 16],
                        'full-front': [12, 14],
                        'full-back': [12, 16],
                        'sleeve': [3, 10],
                      };
                      const [gw, gh] = sizeMap[pricingForm.design_size] || [10, 12];
                      // Mirror server/binPacking: 22" sheet, 0.25" edge padding, 0.1" spacing
                      const SHEET_W = 22;
                      const PAD = 0.25;
                      const SPACING = 0.1;
                      const usableW = SHEET_W - 2 * PAD;
                      const across = Math.max(1, Math.floor((usableW + SPACING) / (gw + SPACING)));
                      const rowsPerFoot = Math.max(1, Math.floor((12 + SPACING) / (gh + SPACING)));
                      const perFoot = across * rowsPerFoot;
                      const feetNeeded = Math.max(1, Math.ceil(pricingForm.quantity / perFoot));
                      // Determine tier from is_rush + deadline_days
                      let tier = 'standard';
                      let rate = 6;
                      if (pricingForm.deadline_days <= 1) { tier = 'Hot Rush'; rate = 12; }
                      else if (pricingForm.is_rush || pricingForm.deadline_days <= 3) { tier = 'Rush'; rate = 8; }
                      else { tier = 'Standard'; rate = 6; }
                      const totalPrintCost = feetNeeded * rate;
                      const perUnitPrintCost = totalPrintCost / pricingForm.quantity;
                      return (
                        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
                          <div className="flex items-center justify-between mb-2">
                            <p className="text-sm font-semibold text-blue-900">DTF Print Cost (deterministic)</p>
                            <span className="text-[10px] bg-blue-200 text-blue-900 px-2 py-0.5 rounded font-semibold uppercase">KolorMatrix · {tier}</span>
                          </div>
                          <div className="text-xs text-blue-800 space-y-0.5">
                            <div>Graphic: {gw}" × {gh}"</div>
                            <div>{across} across × {rowsPerFoot} rows/ft = {perFoot} designs/ft</div>
                            <div>Feet needed: ⌈{pricingForm.quantity} ÷ {perFoot}⌉ = {feetNeeded} ft</div>
                            <div>Sheet cost: {feetNeeded} ft × ${rate}/ft = <span className="font-bold">${totalPrintCost.toFixed(2)}</span></div>
                            <div className="pt-1 border-t border-blue-200 mt-1">Per unit print cost: <span className="font-bold">${perUnitPrintCost.toFixed(2)}</span></div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Cost breakdown */}
                    <div className="grid grid-cols-3 gap-2">
                      <div className="bg-gray-50 rounded-lg p-3 text-center">
                        <p className="text-[10px] text-gray-500 font-medium">Garment Cost</p>
                        <p className="text-lg font-bold text-gray-700">${(pricingResult.garment_cost || 0).toFixed(2)}</p>
                      </div>
                      <div className="bg-gray-50 rounded-lg p-3 text-center">
                        <p className="text-[10px] text-gray-500 font-medium">Print Cost</p>
                        <p className="text-lg font-bold text-gray-700">${(pricingResult.print_cost || 0).toFixed(2)}</p>
                      </div>
                      <div className="bg-purple-50 rounded-lg p-3 text-center">
                        <p className="text-[10px] text-purple-600 font-medium">Margin</p>
                        <p className="text-lg font-bold text-purple-700">{pricingResult.profit_margin_percentage?.toFixed(0)}%</p>
                      </div>
                    </div>

                    {/* Gang sheet breakdown (DTF) */}
                    {pricingResult.gang_sheet_details && pricingResult.gang_sheet_details.designs_per_foot ? (
                      <div className="bg-orange-50 rounded-lg p-3">
                        <p className="text-xs font-semibold text-orange-700 mb-2">KolorMatrix Gang Sheet Breakdown</p>
                        <div className="grid grid-cols-3 gap-2 text-xs">
                          <div className="text-center">
                            <p className="text-gray-500">Design Size</p>
                            <p className="font-bold text-gray-900">{pricingResult.gang_sheet_details.design_width_inches}&quot;x{pricingResult.gang_sheet_details.design_height_inches}&quot;</p>
                          </div>
                          <div className="text-center">
                            <p className="text-gray-500">Per Foot</p>
                            <p className="font-bold text-gray-900">{pricingResult.gang_sheet_details.designs_per_foot} designs</p>
                          </div>
                          <div className="text-center">
                            <p className="text-gray-500">Sheet Needed</p>
                            <p className="font-bold text-gray-900">{pricingResult.gang_sheet_details.sheet_length_feet}ft</p>
                          </div>
                        </div>
                        <div className="flex justify-between mt-2 pt-2 border-t border-orange-200 text-xs">
                          <span className="text-orange-700">Sheet Cost: <strong>${pricingResult.gang_sheet_details.sheet_cost?.toFixed(2)}</strong></span>
                          <span className="text-orange-700">Per Unit: <strong>${pricingResult.gang_sheet_details.cost_per_unit?.toFixed(2)}</strong></span>
                        </div>
                      </div>
                    ) : null}

                    {/* Confidence */}
                    <div className="bg-blue-50 rounded-lg p-2 text-center">
                      <p className="text-xs text-blue-600">AI Confidence: <span className="font-bold">{Math.round((pricingResult.confidence_level || 0) * 100)}%</span></p>
                    </div>

                    {/* Bulk tiers */}
                    {pricingResult.bulk_tier_prices && (
                      <div>
                        <p className="text-sm font-semibold text-gray-700 mb-2">Bulk Pricing Tiers</p>
                        <div className="grid grid-cols-2 gap-2">
                          {Object.entries(pricingResult.bulk_tier_prices).map(([qty, price]) => (
                            <div key={qty} className="bg-gray-50 rounded-lg p-2 text-center">
                              <p className="text-xs text-gray-500">{qty} units</p>
                              <p className="font-bold text-gray-900">${Number(price).toFixed(2)}/ea</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Reasoning */}
                    {pricingResult.reasoning && (
                      <div>
                        <p className="text-sm font-semibold text-gray-700 mb-1">AI Reasoning</p>
                        <p className="text-sm text-gray-600 bg-gray-50 rounded-lg p-3">{pricingResult.reasoning}</p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeSection === 'embroidery' && (() => {
          const jobs: EmbroideryJob[] = embroideryQuery.data ?? [];
          const STATUS_LABELS: Record<EmbroideryJob['status'], { label: string; color: string }> = {
            artwork_received:  { label: 'Artwork received',  color: 'bg-gray-100 text-gray-700' },
            sent_to_digitizer: { label: 'Sent to digitizer', color: 'bg-amber-100 text-amber-800' },
            dst_ready:         { label: 'DST ready',         color: 'bg-blue-100 text-blue-800' },
            in_production:     { label: 'In production',     color: 'bg-purple-100 text-purple-800' },
            completed:         { label: 'Completed',         color: 'bg-green-100 text-green-800' },
            cancelled:         { label: 'Cancelled',         color: 'bg-red-100 text-red-800' },
          };
          return (
            <div>
              <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
                <h2 className="text-2xl font-display font-bold text-gray-900">Embroidery</h2>
                <Link to="/stitch-estimator" className="text-sm font-semibold text-orange-600 hover:underline">Estimate stitches from PNG →</Link>
                <button
                  onClick={() => setEmbroideryUploadOpen(true)}
                  className="flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-lg text-sm font-medium"
                >
                  <Plus className="w-4 h-4" /> New Job
                </button>
              </div>

              {/* Customer quote requests — the paid-digitization pipeline.
                  Sits above the internal jobs grid because a paid request is
                  money already taken: it is the thing waiting on US. */}
              <div className="bg-white border border-gray-200 rounded-xl p-4 mb-6">
                <EmbroideryRequestsPanel />
              </div>

              {jobs.length === 0 ? (
                <div className="bg-white border border-gray-200 rounded-xl p-12 text-center text-gray-500">
                  <p className="text-sm">No embroidery jobs yet. Click <span className="font-semibold">New Job</span> to upload artwork (PNG/JPG).</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {jobs.map((j) => (
                    <div key={j.id} className="bg-white border border-gray-200 rounded-xl overflow-hidden flex flex-col">
                      {j.source_image_url && (
                        <a href={j.source_image_url} target="_blank" rel="noopener noreferrer">
                          <img src={j.source_image_url} alt={j.name} className="w-full aspect-square object-contain bg-gray-50 border-b border-gray-100" />
                        </a>
                      )}
                      <div className="p-3 flex-1 flex flex-col gap-2">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="font-semibold text-gray-900 text-sm truncate" title={j.name}>{j.name}</h3>
                          <button onClick={() => handleDeleteEmbroideryJob(j.id)} className="text-gray-300 hover:text-red-500 shrink-0">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                        <span className={`inline-block text-[10px] font-bold uppercase px-2 py-0.5 rounded ${STATUS_LABELS[j.status].color} w-fit`}>
                          {STATUS_LABELS[j.status].label}
                        </span>
                        {j.notes && <p className="text-xs text-gray-500 line-clamp-2">{j.notes}</p>}
                        <div className="text-[11px] text-gray-400 space-y-0.5">
                          {j.colors && <div>Colors: {j.colors}</div>}
                          {j.digitizer && <div>Digitizer: {j.digitizer}</div>}
                          {j.cost != null && <div>Cost: ${Number(j.cost).toFixed(2)}</div>}
                        </div>
                        <div className="flex flex-wrap gap-1 mt-auto pt-2">
                          <select
                            value={j.status}
                            onChange={(e) => handleChangeEmbroideryStatus(j.id, e.target.value as EmbroideryJob['status'])}
                            className="text-[11px] border border-gray-200 rounded px-1.5 py-1 focus:outline-none"
                          >
                            {Object.entries(STATUS_LABELS).map(([k, v]) => (
                              <option key={k} value={k}>{v.label}</option>
                            ))}
                          </select>
                          <button
                            onClick={() => handleVectorize(j.id)}
                            disabled={embroideryBusy || !j.source_image_url}
                            className="text-[11px] px-2 py-1 rounded bg-gray-100 text-gray-700 hover:bg-gray-200 disabled:opacity-50"
                            title="Trace the image to an SVG preview (potrace)"
                          >
                            Vectorize
                          </button>
                          <label className="text-[11px] px-2 py-1 rounded bg-blue-50 text-blue-700 hover:bg-blue-100 cursor-pointer">
                            {dstUploadForId === j.id ? 'Uploading…' : 'Attach DST'}
                            <input
                              type="file"
                              accept=".dst,application/octet-stream"
                              className="hidden"
                              onChange={(e) => { const f = e.target.files?.[0]; if (f) { setDstUploadForId(j.id); handleAttachDst(j.id, f); } }}
                            />
                          </label>
                          {j.vector_svg_url && <a href={j.vector_svg_url} target="_blank" rel="noopener noreferrer" className="text-[11px] px-2 py-1 rounded bg-gray-100 text-gray-700 hover:bg-gray-200">SVG</a>}
                          {j.dst_file_url && <a href={j.dst_file_url} target="_blank" rel="noopener noreferrer" className="text-[11px] px-2 py-1 rounded bg-green-100 text-green-700 hover:bg-green-200 font-semibold">Download DST</a>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {embroideryUploadOpen && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                  <div className="bg-white rounded-2xl max-w-md w-full">
                    <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between">
                      <h3 className="font-display font-semibold">New Embroidery Job</h3>
                      <button onClick={() => setEmbroideryUploadOpen(false)} className="text-gray-400 hover:text-gray-600">
                        <X className="w-5 h-5" />
                      </button>
                    </div>
                    <div className="p-6 space-y-4">
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Job Name *</label>
                        <input
                          type="text"
                          value={embroideryForm.name}
                          onChange={(e) => setEmbroideryForm((f) => ({ ...f, name: e.target.value }))}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                          placeholder="e.g. Maura Keller Logo - Left Chest"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Artwork (PNG / JPG) *</label>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          onChange={(e) => setEmbroideryForm((f) => ({ ...f, file: e.target.files?.[0] || null }))}
                          className="w-full text-sm"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">Thread Colors</label>
                          <input
                            type="number"
                            min="1"
                            value={embroideryForm.colors}
                            onChange={(e) => setEmbroideryForm((f) => ({ ...f, colors: e.target.value }))}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                            placeholder="e.g. 3"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Notes</label>
                        <textarea
                          value={embroideryForm.notes}
                          onChange={(e) => setEmbroideryForm((f) => ({ ...f, notes: e.target.value }))}
                          rows={3}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm resize-none"
                          placeholder="Placement, size, thread colors, digitizer instructions…"
                        />
                      </div>
                      <div className="flex gap-3">
                        <button
                          onClick={() => setEmbroideryUploadOpen(false)}
                          className="flex-1 px-4 py-2.5 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50"
                        >
                          Cancel
                        </button>
                        <button
                          onClick={handleCreateEmbroideryJob}
                          disabled={embroideryBusy || !embroideryForm.name || !embroideryForm.file}
                          className="flex-1 flex items-center justify-center gap-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white px-4 py-2.5 rounded-lg text-sm font-medium"
                        >
                          {embroideryBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                          Create
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {activeSection === 'mockups' && (() => {
          const allMockups: Mockup[] = mockupsQuery.data ?? [];
          const mq = mockupSearch.trim().toLowerCase();
          const mockups = allMockups
            .filter((m) => mockupStatusFilter === 'all' || m.status === mockupStatusFilter)
            .filter((m) => !mq || [m.name, m.customer_name, m.customer_email, m.product_name]
              .some((v) => (v || '').toLowerCase().includes(mq)))
            .sort((a, b) => {
              if (mockupSortOrder === 'name') return (a.name || '').localeCompare(b.name || '');
              const at = new Date(a.created_at).getTime();
              const bt = new Date(b.created_at).getTime();
              return mockupSortOrder === 'oldest' ? at - bt : bt - at;
            });
          const visibleMockups = mockups.slice(0, mockupVisibleCount);
          const statusCount = (s: Mockup['status']) => allMockups.filter((m) => m.status === s).length;
          const STATUS_COLORS: Record<Mockup['status'], string> = {
            draft: 'bg-gray-100 text-gray-700',
            sent: 'bg-blue-100 text-blue-800',
            approved: 'bg-green-100 text-green-800',
            rejected: 'bg-red-100 text-red-800',
            converted_to_quote: 'bg-purple-100 text-purple-800',
          };
          return (
            <div>
              <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
                <h2 className="text-2xl font-display font-bold text-gray-900">Mockups</h2>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => mockupsQuery.refetch()}
                    disabled={mockupsQuery.isFetching}
                    className="flex items-center gap-2 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 px-3 py-2 rounded-lg text-sm font-medium disabled:opacity-50"
                    title="Reload the mockup list from the server"
                  >
                    <RefreshCw className={`w-4 h-4 ${mockupsQuery.isFetching ? 'animate-spin' : ''}`} />
                    {mockupsQuery.isFetching ? 'Refreshing…' : 'Refresh'}
                  </button>
                  <button
                    onClick={handleBackfillMockupPreviews}
                    disabled={backfilling}
                    className="flex items-center gap-2 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 px-3 py-2 rounded-lg text-sm font-medium disabled:opacity-50"
                    title="Re-render any mockup that doesn't have a flattened preview yet"
                  >
                    {backfilling ? 'Re-rendering…' : 'Re-render Missing Previews'}
                  </button>
                  <button
                    onClick={() => navigate('/design?newMockup=1')}
                    className="flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-lg text-sm font-medium"
                    title="Design a new mockup in Design Studio (screenshot-based, WYSIWYG)"
                  >
                    <Plus className="w-4 h-4" /> New Mockup
                  </button>
                </div>
              </div>

              {mockupAfterSend && (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 mb-4 text-sm">
                  <p className="font-semibold text-blue-900">Approval email sent.</p>
                  <p className="text-blue-800 mt-1 break-all">Shareable link: <a href={mockupAfterSend} className="underline" target="_blank" rel="noopener noreferrer">{mockupAfterSend}</a></p>
                  <button onClick={() => setMockupAfterSend(null)} className="text-xs text-blue-600 mt-2 underline">Dismiss</button>
                </div>
              )}

              {/* Search / filter / sort toolbar */}
              <div className="bg-white border border-gray-200 rounded-xl p-3 mb-4 flex flex-col sm:flex-row sm:items-center gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                  <input
                    type="search"
                    value={mockupSearch}
                    onChange={(e) => setMockupSearch(e.target.value)}
                    placeholder="Search name, customer, product…"
                    className="w-full pl-9 pr-2 py-1.5 border border-gray-200 rounded-lg text-sm"
                    style={{ fontSize: '16px' }}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(['all', 'draft', 'sent', 'approved', 'rejected', 'converted_to_quote'] as const).map((s) => (
                    <button
                      key={s}
                      onClick={() => setMockupStatusFilter(s)}
                      className={`text-xs px-2.5 py-1 rounded-full border font-medium ${
                        mockupStatusFilter === s
                          ? 'bg-gray-900 text-white border-gray-900'
                          : 'bg-white text-gray-600 border-gray-200 hover:border-gray-400'
                      }`}
                    >
                      {s === 'all' ? `All (${allMockups.length})`
                        : `${s.replace(/_/g, ' ')} (${statusCount(s)})`}
                    </button>
                  ))}
                </div>
                <select
                  value={mockupSortOrder}
                  onChange={(e) => setMockupSortOrder(e.target.value as typeof mockupSortOrder)}
                  className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm text-gray-700"
                >
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                  <option value="name">Name A–Z</option>
                </select>
              </div>

              {mockups.length === 0 ? (
                <div className="bg-white border border-gray-200 rounded-xl p-12 text-center text-gray-500">
                  {allMockups.length === 0 ? (
                    <p className="text-sm">No mockups yet. Click <span className="font-semibold">New Mockup</span> to create one for a customer.</p>
                  ) : (
                    <p className="text-sm">
                      No mockups match{mq ? <> "<span className="font-semibold">{mockupSearch}</span>"</> : ''} in this view.{' '}
                      <button className="text-red-600 underline" onClick={() => { setMockupSearch(''); setMockupStatusFilter('all'); }}>Clear filters</button>
                    </p>
                  )}
                </div>
              ) : (
                <>
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {visibleMockups.map((m) => {
                    const pl = m.placement || { x: 35, y: 30, width: 30 };
                    return (
                      <div key={m.id} className="bg-white border border-gray-200 rounded-xl overflow-hidden flex flex-col">
                        {/* aspect-square is only a preferred size — a portrait
                            product photo laid out at w-full stretches the box
                            taller and makes cards in one row different heights.
                            overflow-hidden + absolutely-positioned images make
                            the square a hard constraint. */}
                        <div className="relative bg-gray-50 aspect-square overflow-hidden flex items-center justify-center border-b border-gray-100">
                          {m.preview_image_url ? (
                            <MockupSideScroller
                              alt={m.name || 'Mockup'}
                              images={[
                                { src: m.preview_image_url, label: 'Front' },
                                ...((m as any).preview_image_url_back ? [{ src: (m as any).preview_image_url_back as string, label: 'Back' }] : []),
                                ...((m as any).preview_image_url_sleeve ? [{ src: (m as any).preview_image_url_sleeve as string, label: 'R Sleeve' }] : []),
                                ...((m as any).preview_image_url_sleeve_left ? [{ src: (m as any).preview_image_url_sleeve_left as string, label: 'L Sleeve' }] : []),
                              ]}
                            />
                          ) : (
                            <>
                              {m.product_image_url && (
                                <img src={m.product_image_url} alt={m.product_name || 'Product'} className="absolute inset-0 w-full h-full object-contain" />
                              )}
                              {m.graphic_url && (
                                <img
                                  src={m.graphic_url}
                                  alt="Design"
                                  className="absolute"
                                  style={{ left: `${pl.x}%`, top: `${pl.y}%`, width: `${pl.width}%` }}
                                />
                              )}
                            </>
                          )}
                        </div>
                        <div className="p-3 flex-1 flex flex-col gap-2">
                          <div className="flex items-start justify-between gap-2">
                            <h3
                              className="font-semibold text-gray-900 text-sm truncate cursor-pointer rounded px-0.5 -mx-0.5 hover:bg-orange-50"
                              title="Click to edit name, status, customer and notes"
                              onClick={() => setDetailsMockupTarget(m)}
                            >
                              {m.name || 'Untitled'}
                            </h3>
                            <button onClick={() => handleDeleteMockup(m.id)} className="text-gray-300 hover:text-red-500 shrink-0">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                          <span className={`inline-block text-[10px] font-bold uppercase px-2 py-0.5 rounded ${STATUS_COLORS[m.status]} w-fit`}>
                            {m.status.replace(/_/g, ' ')}
                          </span>
                          <p className="text-xs text-gray-500 line-clamp-1">{m.customer_name || 'Unknown'} · {m.customer_email || 'no email'}</p>
                          <p className="text-[11px] text-gray-400">Product: {m.product_name || '—'}</p>
                          {m.notes && (
                            <p className="text-[11px] text-gray-500 bg-amber-50 border border-amber-100 rounded px-2 py-1 whitespace-pre-wrap line-clamp-3">{m.notes}</p>
                          )}
                          <div className="flex flex-wrap gap-1 mt-auto pt-2">
                            <button
                              onClick={() => setDetailsMockupTarget(m)}
                              className="text-[11px] px-2 py-1 rounded bg-gray-100 text-gray-700 hover:bg-gray-200"
                              title="Edit name, status, customer and notes"
                            >
                              Details
                            </button>
                            <button
                              onClick={() => navigate(`/design?editMockup=${m.id}`)}
                              className="text-[11px] px-2 py-1 rounded bg-gray-100 text-gray-700 hover:bg-gray-200"
                              title="Edit in Design Studio with the existing art pre-loaded"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => void handleSendMockupApproval(m)}
                              disabled={sendingMockupId === m.id}
                              className={`text-[11px] px-2 py-1 rounded disabled:opacity-50 ${
                                m.customer_email
                                  ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                  : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
                              }`}
                              title={m.customer_email
                                ? `Email ${m.customer_email} an approve / request-changes link`
                                : 'No customer email on this mockup yet — click to add one'}
                            >
                              {sendingMockupId === m.id
                                ? 'Sending…'
                                : ['approved', 'rejected'].includes(m.status)
                                  ? 'Send revision'
                                  : 'Send for Approval'}
                            </button>
                            <button
                              onClick={() => setShareMockupTarget(m)}
                              className="text-[11px] px-2 py-1 rounded bg-blue-50 text-blue-700 hover:bg-blue-100"
                              title="Email or text this mockup to anyone (one-off, no approval tracking)"
                            >
                              Share
                            </button>
                            <button
                              onClick={async () => {
                                try {
                                  const res = await fetch(`/api/admin/mockups/${m.id}/duplicate`, {
                                    method: 'POST',
                                    headers: { Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
                                  });
                                  if (!res.ok) throw new Error(`HTTP ${res.status}`);
                                  await mockupsQuery.refetch();
                                  toast('Mockup duplicated — the copy is a new draft');
                                } catch {
                                  toast('Duplicate failed', 'error');
                                }
                              }}
                              className="text-[11px] px-2 py-1 rounded bg-green-50 text-green-700 hover:bg-green-100"
                              title="Copy this mockup as a fresh draft (same design, product, and previews)"
                            >
                              Duplicate
                            </button>
                            {/* Re-render only makes sense for legacy mockups
                                whose preview comes from server compose
                                (graphic_url + placement). Studio mockups
                                store a pre-rendered screenshot and re-render
                                would be a no-op (and confused users into
                                thinking it was what fixed cache-staleness). */}
                            {m.graphic_url && (
                              <button
                                onClick={() => handleRegenerateMockupPreview(m.id)}
                                className="text-[11px] px-2 py-1 rounded bg-gray-100 text-gray-700 hover:bg-gray-200"
                                title="Re-render the flattened preview from the current placement"
                              >
                                Re-render
                              </button>
                            )}
                            <button
                              onClick={() => handleConvertMockup(m.id)}
                              className="text-[11px] px-2 py-1 rounded bg-purple-50 text-purple-700 hover:bg-purple-100"
                            >
                              Convert to Quote
                            </button>
                            {publishedMockupIds.has(m.id) ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className="text-[11px] px-2 py-1 rounded bg-green-100 text-green-700 inline-flex items-center gap-1 cursor-default"
                                  title="Already live as a TSB Direct product"
                                >
                                  ✓ Added to TSB Direct
                                </span>
                                {tsbDirectStoreId != null && publishedByMockupId.get(m.id) && (
                                  <StoreProductCollectionPicker
                                    storeId={tsbDirectStoreId}
                                    product={publishedByMockupId.get(m.id)!}
                                    collections={tsbDirectCollections}
                                    onSaved={() => queryClient.invalidateQueries({ queryKey: ['admin', 'tsb-direct-mockup-ids'] })}
                                  />
                                )}
                              </span>
                            ) : (
                              <button
                                onClick={() => setStoreMockupTarget(m)}
                                className="text-[11px] px-2 py-1 rounded bg-orange-50 text-orange-700 hover:bg-orange-100"
                                title="Publish this mockup as a product in the TSB Direct store"
                              >
                                Add to TSB Direct
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {mockups.length > visibleMockups.length && (
                  <div className="mt-4 text-center">
                    <button
                      onClick={() => setMockupVisibleCount((n) => n + MOCKUP_PAGE_SIZE)}
                      className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
                    >
                      Show more ({mockups.length - visibleMockups.length} more)
                    </button>
                  </div>
                )}
                </>
              )}

            </div>
          );
        })()}

        {/* Mockup details — name, status, customer, notes. */}
        {detailsMockupTarget && (
          <MockupDetailsModal
            mockup={detailsMockupTarget}
            onClose={() => setDetailsMockupTarget(null)}
            onSaved={(patch) => {
              // Patch the cached list in place so the card updates instantly;
              // the refetch then reconciles with what the server actually
              // stored. Without the optimistic write the grid shows the old
              // name for as long as the 117-row refetch takes.
              queryClient.setQueryData<Mockup[]>(['mockups'], (prev) =>
                (prev ?? []).map((m) => (m.id === detailsMockupTarget.id ? { ...m, ...patch } : m)));
              void mockupsQuery.refetch();
              toast('Mockup updated');
            }}
          />
        )}

        {/* Add-to-TSB-Direct modal — publish a mockup as a store product. */}
        {storeMockupTarget && (
          <AddToStoreModal
            mockup={storeMockupTarget}
            collections={tsbDirectCollections}
            onClose={() => setStoreMockupTarget(null)}
            onDone={(msg) => {
              setStoreMockupTarget(null);
              toast(msg);
              queryClient.invalidateQueries({ queryKey: ['admin', 'tsb-direct-mockup-ids'] });
            }}
          />
        )}

        {/* Mockup share modal — ad-hoc email/SMS send. */}
        {shareMockupTarget && (
          <ShareMockupModal
            mockup={shareMockupTarget}
            onClose={() => setShareMockupTarget(null)}
            onSent={(url) => { setMockupAfterSend(url); setShareMockupTarget(null); mockupsQuery.refetch(); }}
          />
        )}

        {/* Mockup create/edit modal — hoisted out of the Mockups section so
            it can also open from the Create Invoice screen. */}
        {mockupModalOpen && (() => {
          const products = (productsQuery.data?.products ?? []) as Product[];
          return (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
              <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-auto">
                <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between sticky top-0 bg-white">
                  <h3 className="font-display font-semibold">{editingMockup ? 'Edit Mockup' : 'New Mockup'}</h3>
                  <button onClick={() => { setMockupModalOpen(false); setEditingMockup(null); setMockupAttachToInvoice(false); }} className="text-gray-400 hover:text-gray-600">
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="p-6 space-y-4">
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Customer</label>
                    <select
                      value={mockupForm.customer_id}
                      onChange={(e) => {
                        const c = (customersQuery.data ?? []).find((x) => String(x.id) === e.target.value);
                        setMockupForm((f) => ({ ...f, customer_id: e.target.value, customer_email: c?.email || f.customer_email, customer_name: c?.name || f.customer_name }));
                      }}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                    >
                      <option value="">— pick a customer —</option>
                      {(customersQuery.data ?? []).map((c) => (
                        <option key={c.id} value={c.id}>{c.name} · {c.email}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Product</label>
                    {(() => {
                      // Selected-product lookup: try the search results
                      // first (fresh), then the first-page products list
                      // (so re-opening an edit-time picked product still
                      // resolves), then a minimal fallback.
                      const searchResults = (mockupProductsQuery.data?.products ?? []) as Product[];
                      const selectedProd = mockupForm.product_id
                        ? (searchResults.find((p) => String(p.id) === mockupForm.product_id)
                          || products.find((p) => String(p.id) === mockupForm.product_id))
                        : null;
                      if (selectedProd) {
                        return (
                          <div className="flex items-center gap-3 border border-gray-300 rounded-lg px-3 py-2">
                            {selectedProd.image_url && (
                              <img src={selectedProd.image_url} alt="" className="w-10 h-10 object-contain rounded" />
                            )}
                            <span className="flex-1 text-sm text-gray-900">{selectedProd.name}</span>
                            <button
                              type="button"
                              onClick={() => { setMockupForm((f) => ({ ...f, product_id: '' })); setMockupProductSearch(''); }}
                              className="text-xs text-gray-500 hover:text-red-600"
                            >
                              Change
                            </button>
                          </div>
                        );
                      }
                      const q = mockupProductSearch.trim();
                      const isFetching = mockupProductsQuery.isFetching;
                      const matches = q.length >= 2 ? searchResults.slice(0, 20) : [];
                      return (
                        <div>
                          <input
                            type="text"
                            value={mockupProductSearch}
                            onChange={(e) => setMockupProductSearch(e.target.value)}
                            placeholder="Search products by name…"
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                            autoFocus
                          />
                          {q.length >= 2 && (
                            <div className="mt-1 max-h-56 overflow-y-auto border border-gray-200 rounded-lg bg-white shadow-sm">
                              {isFetching ? (
                                <div className="px-3 py-2 text-xs text-gray-400">Searching…</div>
                              ) : matches.length === 0 ? (
                                <div className="px-3 py-2 text-xs text-gray-400">No products match "{mockupProductSearch}"</div>
                              ) : (
                                matches.map((p) => (
                                  <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => { setMockupForm((f) => ({ ...f, product_id: String(p.id), placement: defaultPlacementFor(p.category, p.name) })); setMockupProductSearch(''); }}
                                    className="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-gray-50"
                                  >
                                    {p.image_url && <img src={p.image_url} alt="" className="w-8 h-8 object-contain rounded" />}
                                    <span className="flex-1 text-sm text-gray-900">{p.name}</span>
                                  </button>
                                ))
                              )}
                            </div>
                          )}
                          {q.length > 0 && q.length < 2 && (
                            <div className="mt-1 text-[11px] text-gray-400">Type at least 2 characters…</div>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Customer Graphic</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="Paste image URL"
                        value={mockupForm.graphic_url}
                        onChange={(e) => setMockupForm((f) => ({ ...f, graphic_url: e.target.value, graphicFile: null }))}
                        className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm"
                      />
                      <label className="px-3 py-2 border border-gray-300 rounded-lg text-sm cursor-pointer hover:bg-gray-50 whitespace-nowrap">
                        Upload
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => setMockupForm((f) => ({ ...f, graphicFile: e.target.files?.[0] || null }))}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => setMockupBrowseOpen((b) => !b)}
                        className={`px-3 py-2 border rounded-lg text-sm whitespace-nowrap ${mockupBrowseOpen ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-300 hover:bg-gray-50'}`}
                      >
                        {mockupBrowseOpen ? 'Close' : 'Browse'}
                      </button>
                    </div>
                    {mockupForm.graphicFile && <p className="text-[10px] text-gray-500 mt-1">Selected: {mockupForm.graphicFile.name}</p>}
                    {mockupBrowseOpen && (
                      <div className="mt-2 border border-gray-200 rounded-lg p-3 bg-gray-50">
                        <input
                          type="text"
                          value={mockupBrowseSearch}
                          onChange={(e) => setMockupBrowseSearch(e.target.value)}
                          placeholder="Search Art Library + customer uploads…"
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white mb-2"
                        />
                        {(() => {
                          // Normalize both sources into a single item shape
                          // for the grid: a clickable URL + a thumbnail +
                          // a display name + a source tag.
                          type BrowseItem = { key: string; name: string; thumb: string; url: string; tag: 'Library' | 'Customer' };
                          const libItems: BrowseItem[] = (mockupBrowseLibraryQuery.data ?? []).map((d) => ({
                            key: `lib-${d.id}`,
                            name: d.name,
                            thumb: d.thumbnail_url || d.image_url,
                            url: d.image_url,
                            tag: 'Library',
                          }));
                          const custItems: BrowseItem[] = (mockupBrowseCustomerQuery.data ?? [])
                            .map((d) => ({
                              key: `cust-${d.source}-${d.source_id}`,
                              name: d.name || d.user_name || 'Customer design',
                              thumb: d.thumbnail || d.print_url || d.mockup_url || '',
                              url: d.print_url || d.mockup_url || '',
                              tag: 'Customer' as const,
                            }))
                            .filter((i) => i.url);
                          const items = [...libItems, ...custItems];
                          const isLoading = mockupBrowseLibraryQuery.isFetching || mockupBrowseCustomerQuery.isFetching;
                          if (isLoading && items.length === 0) {
                            return <p className="text-xs text-gray-400 py-4 text-center">Loading…</p>;
                          }
                          if (items.length === 0) {
                            return <p className="text-xs text-gray-400 py-4 text-center">No media found{mockupBrowseSearch ? ` for "${mockupBrowseSearch}"` : ''}.</p>;
                          }
                          return (
                            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-64 overflow-y-auto">
                              {items.slice(0, 60).map((it) => (
                                <button
                                  key={it.key}
                                  type="button"
                                  onClick={() => {
                                    setMockupForm((f) => ({ ...f, graphic_url: it.url, graphicFile: null }));
                                    setMockupBrowseOpen(false);
                                  }}
                                  className="group relative border border-gray-200 rounded-lg overflow-hidden bg-white hover:border-red-400 hover:shadow-sm transition text-left"
                                  title={it.name}
                                >
                                  <div className="aspect-square bg-gray-50 flex items-center justify-center">
                                    {it.thumb ? (
                                      <img src={it.thumb} alt="" className="w-full h-full object-contain" loading="lazy" />
                                    ) : (
                                      <span className="text-[10px] text-gray-400">no preview</span>
                                    )}
                                  </div>
                                  <div className="px-1.5 py-1">
                                    <p className="text-[10px] text-gray-700 line-clamp-1">{it.name}</p>
                                    <p className="text-[9px] text-gray-400">{it.tag}</p>
                                  </div>
                                </button>
                              ))}
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </div>

                  {(() => {
                    const prod = products.find((p) => String(p.id) === mockupForm.product_id);
                    const graphicPreview = mockupForm.graphicFile ? URL.createObjectURL(mockupForm.graphicFile) : mockupForm.graphic_url;
                    if (!prod && !graphicPreview) return null;
                    return (
                      <div>
                        <label className="block text-xs text-gray-500 mb-2">Preview & Placement</label>
                        <div className="relative inline-block w-full bg-gray-50 border border-gray-200 rounded-lg overflow-hidden">
                          {prod?.image_url && <img src={prod.image_url} alt={prod.name} className="w-full" />}
                          {graphicPreview && (
                            <img
                              src={graphicPreview}
                              alt="Design"
                              className="absolute"
                              style={{ left: `${mockupForm.placement.x}%`, top: `${mockupForm.placement.y}%`, width: `${mockupForm.placement.width}%` }}
                            />
                          )}
                        </div>
                        <div className="grid grid-cols-3 gap-2 mt-2">
                          <label className="text-xs">X %
                            <input type="range" min={0} max={100} value={mockupForm.placement.x} onChange={(e) => setMockupForm((f) => ({ ...f, placement: { ...f.placement, x: +e.target.value } }))} className="w-full" />
                            <span className="text-[10px] text-gray-500">{mockupForm.placement.x}%</span>
                          </label>
                          <label className="text-xs">Y %
                            <input type="range" min={0} max={100} value={mockupForm.placement.y} onChange={(e) => setMockupForm((f) => ({ ...f, placement: { ...f.placement, y: +e.target.value } }))} className="w-full" />
                            <span className="text-[10px] text-gray-500">{mockupForm.placement.y}%</span>
                          </label>
                          <label className="text-xs">Width %
                            <input type="range" min={5} max={100} value={mockupForm.placement.width} onChange={(e) => setMockupForm((f) => ({ ...f, placement: { ...f.placement, width: +e.target.value } }))} className="w-full" />
                            <span className="text-[10px] text-gray-500">{mockupForm.placement.width}%</span>
                          </label>
                        </div>
                      </div>
                    );
                  })()}

                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Notes (shown to the customer)</label>
                    <textarea value={mockupForm.notes} onChange={(e) => setMockupForm((f) => ({ ...f, notes: e.target.value }))} rows={2} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm resize-none" />
                  </div>

                  <div className="flex gap-3">
                    <button onClick={() => { setMockupModalOpen(false); setEditingMockup(null); setMockupAttachToInvoice(false); }} className="flex-1 px-4 py-2.5 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
                    <button onClick={handleSaveMockup} disabled={mockupBusy} className="flex-1 flex items-center justify-center gap-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white px-4 py-2.5 rounded-lg text-sm font-medium">
                      {mockupBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                      {editingMockup ? 'Save Changes' : 'Create Mockup'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {activeSection === 'fonts' && <CustomFontsAdmin />}

        {activeSection === 'campaigns' && <CampaignsAdmin />}
        {activeSection === 'newsletters' && <NewslettersAdmin />}
        {activeSection === 'christmas-gifts' && <ChristmasGiftsAdmin />}

        {activeSection === 'prospects' && <ProspectsAdmin />}
        {activeSection === 'mail' && <MailAdmin />}
        {activeSection === 'quote-agent' && <QuoteAgentAdmin />}
        {activeSection === 'texts' && (
          <TextsAdmin
            onOpenQuote={(quoteId) => {
              setActiveSection('quotes');
              setQuoteFilter('all');
              setHighlightedQuoteId(String(quoteId));
            }}
          />
        )}
        {activeSection === 'purchasing' && (
          <PurchasingAdmin
            prefillQuoteId={purchasingQuoteId}
            prefillInvoiceId={purchasingInvoiceId}
            onPrefillConsumed={() => { setPurchasingQuoteId(null); setPurchasingInvoiceId(null); }}
          />
        )}

        {activeSection === 'jds' && <JdsAdmin />}

        {activeSection === 'bling' && <RhinestoneAdmin />}

        {activeSection === 'hero-slides' && <HeroSlidesAdmin />}

        {activeSection === 'settings' && (
          <div>
            <h2 className="text-2xl font-display font-bold text-gray-900 mb-6">Settings</h2>

            {/* Tabs */}
            <div className="flex gap-1 mb-6 bg-gray-100 rounded-lg p-1 w-fit">
              {(['business', 'notifications', 'payment'] as const).map(tab => (
                <button
                  key={tab}
                  onClick={() => setSettingsTab(tab)}
                  className={`px-4 py-2 text-sm font-medium rounded-md transition ${
                    settingsTab === tab ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  {tab === 'business' ? 'Business Info' : tab === 'notifications' ? 'Notifications' : 'Payment & Pricing'}
                </button>
              ))}
              {/* Promotions used to be a top-level sidebar item; now it lives
                  here as a tab that swaps the whole section render. */}
              <button
                onClick={() => setActiveSection('promotions')}
                className="px-4 py-2 text-sm font-medium rounded-md text-gray-500 hover:text-gray-700 transition"
              >
                Promotions
              </button>
            </div>

            <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-5">
              {settingsTab === 'business' && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Company Name</label>
                    <input value={settingsForm.companyName || ''} onChange={e => handleSettingsChange('companyName', e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Address Line 1</label>
                    <AddressAutocompleteInput
                      value={settingsForm.address1 || ''}
                      onChange={(v) => handleSettingsChange('address1', v)}
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Address Line 2</label>
                    <input value={settingsForm.address2 || ''} onChange={e => handleSettingsChange('address2', e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Phone</label>
                      <input value={settingsForm.phone || ''} onChange={e => handleSettingsChange('phone', e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Email</label>
                      <input value={settingsForm.email || ''} onChange={e => handleSettingsChange('email', e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Business Hours</label>
                    <textarea rows={3} value={settingsForm.businessHours || ''} onChange={e => handleSettingsChange('businessHours', e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Service Area</label>
                    <input value={settingsForm.serviceArea || ''} onChange={e => handleSettingsChange('serviceArea', e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                </>
              )}

              {settingsTab === 'notifications' && (
                <>
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-medium text-gray-700">Email Notifications</p>
                      <p className="text-xs text-gray-500">Send email notifications for quotes and orders</p>
                    </div>
                    <button
                      onClick={() => handleSettingsChange('emailNotifications', settingsForm.emailNotifications === 'true' ? 'false' : 'true')}
                      className={`w-12 h-6 rounded-full transition ${settingsForm.emailNotifications === 'true' ? 'bg-blue-600' : 'bg-gray-300'}`}
                    >
                      <div className={`w-5 h-5 bg-white rounded-full shadow transition-transform ${settingsForm.emailNotifications === 'true' ? 'translate-x-6' : 'translate-x-0.5'}`} />
                    </button>
                  </div>
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-medium text-gray-700">SMS Notifications</p>
                      <p className="text-xs text-gray-500">Send SMS alerts via Twilio</p>
                    </div>
                    <button
                      onClick={() => handleSettingsChange('smsNotifications', settingsForm.smsNotifications === 'true' ? 'false' : 'true')}
                      className={`w-12 h-6 rounded-full transition ${settingsForm.smsNotifications === 'true' ? 'bg-blue-600' : 'bg-gray-300'}`}
                    >
                      <div className={`w-5 h-5 bg-white rounded-full shadow transition-transform ${settingsForm.smsNotifications === 'true' ? 'translate-x-6' : 'translate-x-0.5'}`} />
                    </button>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Admin Email</label>
                    <input value={settingsForm.adminEmail || ''} onChange={e => handleSettingsChange('adminEmail', e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Admin Phone (for SMS)</label>
                    <input value={settingsForm.adminPhone || ''} onChange={e => handleSettingsChange('adminPhone', e.target.value)} placeholder="+14706221392" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">From Email (Resend sender)</label>
                    <input value={settingsForm.fromEmail || ''} onChange={e => handleSettingsChange('fromEmail', e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                </>
              )}

              {settingsTab === 'payment' && (
                <>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Deposit Percentage</label>
                      <div className="relative">
                        <input type="number" value={settingsForm.depositPercent || ''} onChange={e => handleSettingsChange('depositPercent', e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm pr-8 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                        <span className="absolute right-3 top-2 text-sm text-gray-400">%</span>
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Tax Rate</label>
                      <div className="relative">
                        <input type="number" step="0.1" value={settingsForm.taxRate || ''} onChange={e => handleSettingsChange('taxRate', e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm pr-8 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                        <span className="absolute right-3 top-2 text-sm text-gray-400">%</span>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Rush Fee</label>
                      <div className="relative">
                        <span className="absolute left-3 top-2 text-sm text-gray-400">$</span>
                        <input type="number" value={settingsForm.rushFee || ''} onChange={e => handleSettingsChange('rushFee', e.target.value)} className="w-full border border-gray-200 rounded-lg pl-7 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Design Fee</label>
                      <div className="relative">
                        <span className="absolute left-3 top-2 text-sm text-gray-400">$</span>
                        <input type="number" value={settingsForm.designFee || ''} onChange={e => handleSettingsChange('designFee', e.target.value)} className="w-full border border-gray-200 rounded-lg pl-7 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                      </div>
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Free Shipping Threshold</label>
                    <div className="relative">
                      <span className="absolute left-3 top-2 text-sm text-gray-400">$</span>
                      <input type="number" value={settingsForm.freeShippingThreshold || ''} onChange={e => handleSettingsChange('freeShippingThreshold', e.target.value)} className="w-full border border-gray-200 rounded-lg pl-7 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                  </div>
                </>
              )}

              {/* Save button */}
              <div className="pt-4 border-t border-gray-100">
                <button
                  onClick={handleSaveSettings}
                  disabled={settingsSaving}
                  className="px-6 py-2.5 bg-blue-600 text-white text-sm font-semibold rounded-lg hover:bg-blue-700 transition disabled:opacity-50"
                >
                  {settingsSaving ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Quote / Order Detail Drawer */}
        {filesQuote && (
          <QuoteFilesModal quote={filesQuote} onClose={() => setFilesQuote(null)} />
        )}

        {detailQuote && (() => {
          const q = detailQuote as Quote & { deposit_amount?: number | null; balance_paid_at?: string | null };
          const customerEmail = (q as Quote).customer_email || (q as Quote).customerEmail || '';
          const productName = (q as Quote).product_name || (q as Quote).productName || '';
          const createdAt = (q as Quote).created_at || (q as Quote).createdAt || '';
          const shippingAddress = (q as Quote).shipping_address as { street?: string; city?: string; state?: string; zip?: string } | undefined;
          const quotePrice = q.estimated_price != null ? Number(q.estimated_price) : 0;
          const acceptedAt = (q as Quote & { accepted_at?: string | null }).accepted_at || null;
          const balancePaidAt = q.balance_paid_at || null;
          // The resolved money block wins, exactly as it does for the row in
          // the list (see paidState). An invoice-billed job collects on the
          // invoice: quote 331 took a $54.95 Stripe deposit on its invoice,
          // and because the webhook stamps accepted_at but NOT
          // deposit_amount, the arithmetic below read "Deposit Paid $0.00 /
          // Balance Due $99.13" while the list two clicks away said "Deposit
          // paid". Same job, two answers.
          const money = (q as Quote).money;
          // Until the deposit is actually paid, what's DUE is 50% of the
          // current total — the stored deposit_amount is a snapshot from the
          // last send-price and goes stale when line items change after it.
          // Once accepted, the column holds what was actually paid (the
          // webhook overwrites it), so show that.
          const total = money && money.total > 0 ? money.total : quotePrice;
          const depositRequired = acceptedAt
            ? (q.deposit_amount != null ? Number(q.deposit_amount) : 0)
            : Math.round(total * 50) / 100;
          const paid = money
            ? money.collected
            : (balancePaidAt ? total : (acceptedAt ? depositRequired : 0));
          const balance = money ? money.due : total - paid;
          // Money having arrived is the thing worth showing, whatever the
          // quote's own columns say about acceptance.
          const collectedSomething = paid > 0 || !!acceptedAt;
          const settled = money ? money.paidInFull : !!balancePaidAt;

          return (
            <div className="fixed inset-0 z-50 flex justify-end" onClick={() => setDetailQuote(null)}>
              <div className="absolute inset-0 bg-black/50" />
              <div
                className="relative bg-white w-full md:max-w-2xl lg:max-w-3xl h-full overflow-auto shadow-2xl animate-slide-in-right"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="sticky top-0 bg-white border-b border-gray-200 px-5 py-4 flex items-center justify-between z-10">
                  <div>
                    <h3 className="font-display font-semibold text-gray-900 text-lg">Quote #{q.id}</h3>
                    <p className="text-xs text-gray-500">{createdAt ? new Date(createdAt).toLocaleString() : ''}</p>
                  </div>
                  <button onClick={() => setDetailQuote(null)} className="p-2 hover:bg-gray-100 rounded-lg">
                    <X className="w-5 h-5 text-gray-500" />
                  </button>
                </div>

                <div className="p-5 space-y-5">
                  {/* Status */}
                  <div className="flex items-center gap-2 flex-wrap">
                    <StatusBadge status={q.status} archiveReason={(q as any).archive_reason} />
                    {!acceptedAt && !balancePaidAt &&
                      ['accepted', 'awaiting_approval', 'approved', 'in_production', 'ready', 'completed'].includes(q.status || '') && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">
                        ⚠ NO PAYMENT ON FILE
                      </span>
                    )}
                    <BlanksBadge status={(q as any).blanks_status} poNumber={(q as any).blanks_po_number} />
                    <span className="flex items-center gap-1.5 text-xs text-gray-500">
                      Due
                      <DueDateCell
                        value={q.date_needed}
                        done={quoteIsDone(q.status)}
                        saving={dueDateMutation.isPending && dueDateMutation.variables?.id === String(q.id)}
                        onChange={(date) => {
                          dueDateMutation.mutate({ id: String(q.id), date });
                          setDetailQuote({ ...(q as Quote), date_needed: date } as Quote);
                        }}
                      />
                    </span>
                    {(q as Quote & { triage?: { urgency?: string } }).triage?.urgency && (
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        (q as Quote & { triage?: { urgency?: string } }).triage?.urgency === 'rush' ? 'bg-red-600 text-white' :
                        (q as Quote & { triage?: { urgency?: string } }).triage?.urgency === 'high' ? 'bg-red-100 text-red-700' :
                        (q as Quote & { triage?: { urgency?: string } }).triage?.urgency === 'medium' ? 'bg-yellow-100 text-yellow-700' :
                        'bg-green-100 text-green-700'
                      }`}>
                        {(q as Quote & { triage?: { urgency?: string } }).triage?.urgency?.toUpperCase()}
                      </span>
                    )}
                  </div>

                  {/* Can this come off the shelf instead of an S&S order? */}
                  <ShelfMatch productName={productName} />

                  {/* AI Triage summary */}
                  {(q as Quote & { triage?: { summary?: string; complexity?: string; estimated_hours?: number } }).triage?.summary && (
                    <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                      <p className="text-xs font-semibold text-blue-600 uppercase mb-1">AI Triage</p>
                      <p className="text-sm text-blue-800">{(q as Quote & { triage?: { summary?: string } }).triage?.summary}</p>
                      <div className="flex gap-3 mt-1 text-[10px] text-blue-600">
                        {(q as Quote & { triage?: { complexity?: string } }).triage?.complexity && (
                          <span>Complexity: <strong>{(q as Quote & { triage?: { complexity?: string } }).triage?.complexity}</strong></span>
                        )}
                        {(q as Quote & { triage?: { estimated_hours?: number } }).triage?.estimated_hours && (
                          <span>Est: <strong>{(q as Quote & { triage?: { estimated_hours?: number } }).triage?.estimated_hours}h</strong></span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Embroidery workflow, inline. When this quote was
                      converted to an embroidery request, the whole job —
                      DST/PDF profile attachments, stitch counts, pricing
                      lines, quote email — is worked right here. Renders
                      nothing for non-embroidery quotes. */}
                  <QuoteEmbroiderySection quoteId={Number(q.id)} />

                  {/* Design preview — prefer the flattened mockup so what
                      the admin sees here matches the customer's approval
                      page and the recent-quotes thumbnail. The raw
                      design_url is still linked through for downloads. */}
                  {(q.mockup_image_url || q.design_url || (q.extra_design_urls?.length ?? 0) > 0) && (
                    <div>
                      <p className="text-xs font-semibold text-gray-500 uppercase mb-2">
                        Design
                        {q.extra_design_urls && q.extra_design_urls.length > 0 && (
                          <span className="ml-2 text-orange-600 normal-case">
                            (+{q.extra_design_urls.length} more)
                          </span>
                        )}
                      </p>
                      {/* Every side the mockup carries, not just front+back —
                          a sleeve proof lived in the column and never showed
                          here, so the admin saw a two-view proof of a
                          three-view job (quote #309). */}
                      {(() => {
                        const views = [
                          { url: q.mockup_image_url, label: 'Front' },
                          { url: q.mockup_image_url_back, label: 'Back' },
                          { url: q.mockup_image_url_sleeve, label: 'Right Sleeve' },
                          { url: q.mockup_image_url_sleeve_left, label: 'Left Sleeve' },
                        ].filter((v): v is { url: string; label: string } => Boolean(v.url));
                        return !(q.mockup_image_url || q.design_url) ? null : views.length > 1 ? (
                        <div className="relative">
                          <div className={`grid gap-2 ${views.length >= 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
                            {views.map((v) => (
                              <a key={v.label} href={v.url} target="_blank" rel="noreferrer" className="block">
                                <img src={v.url} alt={`Mockup ${v.label.toLowerCase()}`} className={`w-full max-h-64 object-contain rounded-lg ${ART_TILE}`} />
                                <p className="mt-1 text-center text-[10px] uppercase tracking-wider text-gray-500">{v.label}</p>
                              </a>
                            ))}
                          </div>
                          {/* One ✕ for the set — the sides are one mockup, so
                              they come off together. */}
                          <button
                            aria-label="Remove mockup"
                            onClick={() => removeQuotePrimaryMockup(q as Quote)}
                            className="absolute right-2 top-2 h-6 w-6 rounded-full bg-black/60 text-xs leading-6 text-white hover:bg-red-600"
                          >✕</button>
                        </div>
                      ) : (
                        <div className="relative">
                          <a href={q.design_url || q.mockup_image_url || '#'} target="_blank" rel="noreferrer" className="block">
                            <img src={q.mockup_image_url || q.design_url || ''} alt="Design" className={`w-full max-h-64 object-contain rounded-lg ${ART_TILE}`} />
                          </a>
                          <button
                            aria-label={q.mockup_image_url ? 'Remove mockup' : 'Remove uploaded graphic'}
                            onClick={() => (q.mockup_image_url
                              ? removeQuotePrimaryMockup(q as Quote)
                              : removeQuoteGraphic(q as Quote, q.design_url!))}
                            className="absolute right-2 top-2 h-6 w-6 rounded-full bg-black/60 text-xs leading-6 text-white hover:bg-red-600"
                          >✕</button>
                        </div>
                      );
                      })()}
                      {/* The preview above prefers the mockup, which would
                          otherwise bury the print file the shop actually
                          prints from. Show it alongside whenever it's a
                          different image. */}
                      {q.mockup_image_url && q.design_url && q.design_url !== q.mockup_image_url && (
                        <a href={q.design_url} target="_blank" rel="noreferrer" className="mt-2 block w-28">
                          <img src={q.design_url} alt="Print file" className={`w-28 h-28 object-contain rounded-lg ${ART_TILE}`} />
                          <p className="mt-1 text-center text-[10px] uppercase tracking-wider text-gray-500">Print file</p>
                        </a>
                      )}
                      {q.extra_design_urls && q.extra_design_urls.length > 0 && (
                        <div className="mt-2 grid grid-cols-3 gap-2">
                          {q.extra_design_urls.map((u, i) => {
                            const name = decodeURIComponent((u.split('/').pop() || '').replace(/-\d+\.[^.]+$/, ''));
                            return (
                              <div key={`${u}-${i}`} className="relative">
                                <a href={u} target="_blank" rel="noreferrer" className="block">
                                  <img src={u} alt={name || `Extra design ${i + 1}`} className={`w-full h-24 object-contain rounded-lg ${ART_TILE}`} />
                                  {name && <p className="mt-1 truncate text-[10px] text-gray-600" title={name}>{name}</p>}
                                </a>
                                <button
                                  aria-label="Remove uploaded graphic"
                                  onClick={() => removeQuoteGraphic(q as Quote, u)}
                                  className="absolute right-1 top-1 h-5 w-5 rounded-full bg-black/60 text-[10px] leading-5 text-white hover:bg-red-600"
                                >✕</button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                      <div className="flex gap-2 mt-2">
                        <button
                          onClick={() => sendQuoteToArtLibrary(q)}
                          className="flex-1 text-xs font-medium text-orange-700 bg-orange-50 hover:bg-orange-100 px-3 py-2 rounded-lg flex items-center justify-center gap-1"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          Send to Art Library
                        </button>
                        <button
                          onClick={() => downloadQuoteGraphic(q)}
                          className="flex-1 text-xs font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 px-3 py-2 rounded-lg flex items-center justify-center gap-1"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download
                        </button>
                      </div>
                      <label className={`w-full mt-2 text-xs font-medium text-green-700 bg-green-50 hover:bg-green-100 px-3 py-2 rounded-lg flex items-center justify-center gap-1 cursor-pointer ${uploadingQuoteGraphic ? 'opacity-50 pointer-events-none' : ''}`}>
                        <Upload className="w-3.5 h-3.5" />
                        {uploadingQuoteGraphic ? 'Uploading…' : 'Upload graphics'}
                        <input type="file" accept="image/*" multiple className="hidden"
                          onChange={(e) => { uploadQuoteGraphics(q as Quote, e.target.files); e.target.value = ''; }} />
                      </label>
                      {/* Studio mockups are a print-flow tool — hidden for
                          embroidery conversions, where the DST/PDF profile
                          IS the proof. */}
                      {!detailHasEmbroidery && (<>
                      <button
                        onClick={() => navigate(`/design?attachToQuote=${q.id}`)}
                        className="w-full mt-2 text-xs font-medium text-purple-700 bg-purple-50 hover:bg-purple-100 px-3 py-2 rounded-lg flex items-center justify-center gap-1"
                      >
                        <Palette className="w-3.5 h-3.5" />
                        Design mockup in Studio
                      </button>
                      <button
                        onClick={() => { setMockupPickerFor('quote-primary'); setMockupPickerSearch(''); setMockupPickerOpen(true); }}
                        className="w-full mt-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 px-3 py-2 rounded-lg flex items-center justify-center gap-1"
                      >
                        <GalleryHorizontal className="w-3.5 h-3.5" />
                        {q.mockup_image_url ? 'Change mockup' : 'Pick mockup from Studio'}
                      </button>
                      </>)}
                      {q.mockup_image_url && (
                        <button
                          onClick={() => sendQuoteMockup(q as Quote)}
                          disabled={sendingQuoteMockup}
                          className="w-full mt-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 px-3 py-2 rounded-lg flex items-center justify-center gap-1 disabled:opacity-50"
                        >
                          <Send className="w-3.5 h-3.5" />
                          {sendingQuoteMockup
                            ? 'Sending…'
                            : (q.status === 'approved' || q.mockup_approved_at || q.mockup_rejected_at)
                              ? 'Send updated mockup for re-approval'
                              : q.status === 'awaiting_approval' ? 'Re-send mockup for approval' : 'Send mockup for approval'}
                        </button>
                      )}
                      {q.mockup_image_url && (
                        <button
                          onClick={() => { setMockupPickerFor('quote-extra'); setMockupPickerSearch(''); setMockupPickerOpen(true); }}
                          className="w-full mt-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 px-3 py-2 rounded-lg flex items-center justify-center gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add another mockup
                        </button>
                      )}
                      {Array.isArray((q as Quote).extra_mockups) && ((q as Quote).extra_mockups?.length ?? 0) > 0 && (
                        <div className="mt-2 grid grid-cols-3 gap-2">
                          {((q as Quote).extra_mockups ?? []).map((m, i) => (
                            <div key={`${m.front}-${i}`} className="relative rounded-lg border border-gray-200 bg-gray-50 p-1">
                              {/* Every side, so the shop can check what the
                                  customer will be asked to approve. */}
                              <div className="flex gap-1">
                                {([[m.front, 'Front'], [m.back, 'Back'], [m.sleeve, 'Sleeve R'], [m.sleeve_left, 'Sleeve L']] as Array<[string | null | undefined, string]>)
                                  .filter(([url]) => !!url)
                                  .map(([url, label]) => (
                                    <a key={label} href={url!} target="_blank" rel="noreferrer" className="min-w-0 flex-1">
                                      <img src={url!} alt={`Mockup ${i + 2} ${label}`} className="h-20 w-full rounded bg-white object-contain" />
                                      <span className="block text-center text-[9px] uppercase tracking-wide text-gray-400">{label}</span>
                                    </a>
                                  ))}
                              </div>
                              <button
                                aria-label="Remove mockup"
                                onClick={async () => {
                                  try {
                                    const r = await fetch(`/api/quotes/admin/${q.id}/extra-mockup`, {
                                      method: 'DELETE',
                                      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
                                      // Send both: a back-only or sleeve-only
                                      // entry has no front to match on.
                                      body: JSON.stringify({ front: m.front ?? undefined, mockup_id: m.mockup_id ?? undefined }),
                                    });
                                    const upd = await r.json();
                                    if (!r.ok) throw new Error(upd.error || 'Remove failed');
                                    setDetailQuote(upd as Quote);
                                    queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                                  } catch (err) {
                                    toast((err as Error).message || 'Remove failed', 'error');
                                  }
                                }}
                                className="absolute right-1 top-1 h-5 w-5 rounded-full bg-black/60 text-[10px] leading-5 text-white"
                              >✕</button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {!(q.mockup_image_url || q.design_url || (q.extra_design_urls?.length ?? 0) > 0) && (
                    <div>
                      <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Design</p>
                      <p className="text-sm text-gray-500 italic mb-2">No design on this quote yet.</p>
                      <label className={`w-full mb-2 text-xs font-medium text-green-700 bg-green-50 hover:bg-green-100 px-3 py-2 rounded-lg flex items-center justify-center gap-1 cursor-pointer ${uploadingQuoteGraphic ? 'opacity-50 pointer-events-none' : ''}`}>
                        <Upload className="w-3.5 h-3.5" />
                        {uploadingQuoteGraphic ? 'Uploading…' : 'Upload graphics'}
                        <input type="file" accept="image/*" multiple className="hidden"
                          onChange={(e) => { uploadQuoteGraphics(q as Quote, e.target.files); e.target.value = ''; }} />
                      </label>
                      {!detailHasEmbroidery && (<>
                      <button
                        onClick={() => navigate(`/design?attachToQuote=${q.id}`)}
                        className="w-full mb-2 text-xs font-medium text-purple-700 bg-purple-50 hover:bg-purple-100 px-3 py-2 rounded-lg flex items-center justify-center gap-1"
                      >
                        <Palette className="w-3.5 h-3.5" />
                        Design mockup in Studio
                      </button>
                      <button
                        onClick={() => { setMockupPickerFor('quote-primary'); setMockupPickerSearch(''); setMockupPickerOpen(true); }}
                        className="w-full text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 px-3 py-2 rounded-lg flex items-center justify-center gap-1"
                      >
                        <GalleryHorizontal className="w-3.5 h-3.5" />
                        Pick mockup from Studio
                      </button>
                      </>)}
                    </div>
                  )}

                  {/* Customer — inline editor for name / email / phone */}
                  <QuoteCustomerEditor
                    quote={q as Quote}
                    onSaved={(updated) => {
                      setDetailQuote(updated as Quote);
                      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                    }}
                  />

                  {/* Line items editor — product, sizes, print areas, pricing
                      all live as editable line items. Customer-submitted
                      values have been backfilled as the first item. The
                      product picker hits the catalog via live search so it
                      can find any of the 5k+ products without preloading.
                      Hidden for converted embroidery quotes — their pricing
                      lives in the embroidery panel above. */}
                  {detailHasEmbroidery ? (
                    <p className="text-xs text-gray-500 border border-dashed border-gray-200 rounded-lg p-3">
                      This quote was converted to embroidery — pricing and line items live in the embroidery request above.
                    </p>
                  ) : (
                  <QuoteItemsEditor
                    // The editor seeds its drafts on mount, so remount when
                    // the drawer's slim row is hydrated with the full quote
                    // (items arriving after open) — else it stays empty.
                    key={`qie-${(q as Quote).id}-${Array.isArray((q as Quote).items) ? 'full' : 'slim'}`}
                    quote={q as Quote}
                    onSaved={(updated) => {
                      setDetailQuote(updated as Quote);
                      queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                      queryClient.invalidateQueries({ queryKey: ['admin', 'orders'] });
                    }}
                  />
                  )}

                  {/* Shipping */}
                  <div>
                    <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Fulfillment</p>
                    <p className="text-sm text-gray-700 capitalize">{q.shipping_method || 'pickup'}</p>
                    {shippingAddress && (shippingAddress.street || shippingAddress.city) && (
                      <p className="text-sm text-gray-600 mt-1">
                        {shippingAddress.street}<br />
                        {shippingAddress.city}{shippingAddress.city && shippingAddress.state && ', '}{shippingAddress.state} {shippingAddress.zip}
                      </p>
                    )}
                  </div>

                  {/* Customer Notes */}
                  {q.notes && (
                    <div>
                      <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Customer Notes</p>
                      <p className="text-sm text-gray-700 whitespace-pre-wrap bg-yellow-50 border border-yellow-200 rounded-lg p-3">{q.notes}</p>
                    </div>
                  )}

                  {/* Admin Private Notes */}
                  <div>
                    <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Internal Notes (admin only)</p>
                    <textarea
                      value={adminNotesDraft}
                      onChange={(e) => setAdminNotesDraft(e.target.value)}
                      placeholder="Private notes for your team — customers never see this..."
                      className="w-full text-sm text-gray-700 bg-blue-50 border border-blue-200 rounded-lg p-3 min-h-[80px] focus:outline-none focus:ring-2 focus:ring-blue-400"
                      style={{ fontSize: '16px' }}
                    />
                    <button
                      disabled={adminNotesSaving || adminNotesDraft === (q.admin_notes || '')}
                      onClick={async () => {
                        setAdminNotesSaving(true);
                        try {
                          await updateAdminNotes(String(q.id), adminNotesDraft);
                          queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                          queryClient.invalidateQueries({ queryKey: ['admin', 'orders'] });
                          setDetailQuote({ ...(q as Quote), admin_notes: adminNotesDraft } as Quote);
                        } catch (err) {
                          alert('Failed to save notes: ' + (err as Error).message);
                        } finally {
                          setAdminNotesSaving(false);
                        }
                      }}
                      className="mt-2 px-4 py-2 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed"
                    >
                      {adminNotesSaving ? 'Saving...' : 'Save Notes'}
                    </button>
                  </div>

                  {/* AI Assistant (DeepSeek) */}
                  <div className="border-t border-gray-200 pt-5">
                    <p className="text-xs font-semibold text-purple-600 uppercase mb-3 flex items-center gap-1">
                      ✨ AI Assistant
                    </p>

                    {/* Triage */}
                    <div className="mb-4">
                      <button
                        disabled={aiTriageLoading}
                        onClick={async () => {
                          setAiTriageLoading(true);
                          try {
                            const quoteText = [
                              `Product: ${productName}`,
                              `Quantity: ${q.quantity}`,
                              q.color ? `Color: ${q.color}` : '',
                              q.date_needed ? `Deadline: ${q.date_needed}` : '',
                              q.notes ? `Notes: ${q.notes}` : '',
                            ].filter(Boolean).join('\n');
                            const result = await classifyQuote(quoteText, q.id);
                            setAiTriage(result);
                            queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                          } catch (err) {
                            alert('Triage failed: ' + (err as Error).message);
                          } finally {
                            setAiTriageLoading(false);
                          }
                        }}
                        className="w-full px-3 py-2 text-xs font-semibold bg-purple-100 text-purple-700 rounded-lg hover:bg-purple-200 disabled:opacity-50"
                      >
                        {aiTriageLoading ? 'Analyzing...' : '🔍 Classify & Triage'}
                      </button>
                      {aiTriage && (
                        <div className="mt-2 bg-purple-50 border border-purple-200 rounded-lg p-3 text-xs space-y-1">
                          <p><span className="font-semibold">Urgency:</span> <span className={`capitalize ${aiTriage.urgency === 'rush' || aiTriage.urgency === 'high' ? 'text-red-600 font-bold' : 'text-gray-700'}`}>{aiTriage.urgency}</span></p>
                          <p><span className="font-semibold">Complexity:</span> <span className="capitalize">{aiTriage.complexity}</span></p>
                          <p><span className="font-semibold">Est. hours:</span> {aiTriage.estimated_hours}</p>
                          <p><span className="font-semibold">Dept:</span> <span className="capitalize">{aiTriage.recommended_department}</span></p>
                          <p><span className="font-semibold">Follow up:</span> {aiTriage.suggested_followup_time}</p>
                          <p className="text-gray-700 pt-1 border-t border-purple-200">{aiTriage.summary}</p>
                        </div>
                      )}
                    </div>

                    {/* Pricing Suggestion */}
                    {total === 0 && (
                      <div className="mb-4">
                        <button
                          disabled={aiPriceLoading}
                          onClick={async () => {
                            setAiPriceLoading(true);
                            try {
                              const days = q.date_needed ? Math.ceil((new Date(q.date_needed).getTime() - Date.now()) / 86400000) : undefined;
                              const result = await suggestPrice({
                                product_type: productName.toLowerCase().includes('hood') ? 'hoodie' : productName.toLowerCase().includes('polo') ? 'polo' : 't-shirt',
                                quantity: q.quantity,
                                print_areas: Array.isArray((q as Quote).print_areas) ? ((q as Quote).print_areas as unknown[]).length : 1,
                                is_rush: days !== undefined && days < 7,
                                deadline_days: days,
                              });
                              setAiPriceResult(result);
                            } catch (err) {
                              alert('Pricing failed: ' + (err as Error).message);
                            } finally {
                              setAiPriceLoading(false);
                            }
                          }}
                          className="w-full px-3 py-2 text-xs font-semibold bg-green-100 text-green-700 rounded-lg hover:bg-green-200 disabled:opacity-50"
                        >
                          {aiPriceLoading ? 'Calculating...' : '💰 Suggest Price'}
                        </button>
                        {aiPriceResult && (
                          <div className="mt-2 bg-green-50 border border-green-200 rounded-lg p-3 text-xs space-y-1">
                            <p className="text-base font-bold text-green-700">${Number(aiPriceResult.suggested_price).toFixed(2)}/unit</p>
                            <p className="text-gray-600">Margin: {aiPriceResult.profit_margin_percentage}% · Confidence: {Math.round(aiPriceResult.confidence_level * 100)}%</p>
                            {aiPriceResult.bulk_tier_prices && (
                              <div className="grid grid-cols-4 gap-1 pt-1">
                                {Object.entries(aiPriceResult.bulk_tier_prices).map(([qty, price]) => (
                                  <div key={qty} className="text-center">
                                    <p className="text-[10px] text-gray-500">{qty}+</p>
                                    <p className="font-semibold">${Number(price).toFixed(2)}</p>
                                  </div>
                                ))}
                              </div>
                            )}
                            <p className="text-gray-600 italic pt-1 border-t border-green-200">{aiPriceResult.reasoning}</p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Draft Reply */}
                    <div>
                      <p className="text-[10px] text-gray-500 mb-1">Draft an email reply — what's the customer asking?</p>
                      <textarea
                        value={aiDraftQuestion}
                        onChange={(e) => setAiDraftQuestion(e.target.value)}
                        placeholder="e.g. Can you do 50 shirts by next Friday?"
                        rows={2}
                        className="w-full text-xs border border-gray-200 rounded-lg p-2 focus:outline-none focus:ring-2 focus:ring-purple-400"
                        style={{ fontSize: '16px' }}
                      />
                      <button
                        disabled={aiDraftLoading || !aiDraftQuestion.trim()}
                        onClick={async () => {
                          setAiDraftLoading(true);
                          try {
                            const ctx = `Quote #${q.id}, ${q.quantity}× ${productName}${q.date_needed ? ', needed by ' + q.date_needed : ''}${total > 0 ? ', total $' + total.toFixed(2) : ''}`;
                            const result = await draftReply(aiDraftQuestion, customerEmail, ctx);
                            setAiDraft(result);
                          } catch (err) {
                            alert('Draft failed: ' + (err as Error).message);
                          } finally {
                            setAiDraftLoading(false);
                          }
                        }}
                        className="mt-1 w-full px-3 py-2 text-xs font-semibold bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:opacity-50"
                      >
                        {aiDraftLoading ? 'Drafting...' : '✍️ Draft Reply'}
                      </button>
                      {aiDraft && (
                        <div className="mt-2 space-y-2">
                          {(['professional', 'friendly', 'urgent'] as const).map((tone) => (
                            <div key={tone} className="bg-purple-50 border border-purple-200 rounded-lg p-2">
                              <div className="flex items-center justify-between mb-1">
                                <span className="text-[10px] font-bold uppercase text-purple-700">{tone}</span>
                                <span className="flex items-center gap-2">
                                  <button
                                    onClick={() => setEmailPrefill({ body: aiDraft[tone], key: Date.now() })}
                                    className="text-[10px] font-semibold text-indigo-600 hover:underline"
                                  >
                                    Use in email
                                  </button>
                                  <button
                                    onClick={() => {
                                      navigator.clipboard.writeText(aiDraft[tone]);
                                      alert('Copied!');
                                    }}
                                    className="text-[10px] text-purple-600 hover:underline"
                                  >
                                    Copy
                                  </button>
                                </span>
                              </div>
                              <p className="text-xs text-gray-800 whitespace-pre-wrap">{aiDraft[tone]}</p>
                            </div>
                          ))}
                          <button
                            onClick={() => setEmailPrefill({ body: aiDraft.friendly, key: Date.now() })}
                            className="block w-full text-center px-3 py-2 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700"
                          >
                            📧 Open in email composer
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Pricing */}
                  {total > 0 && !detailHasEmbroidery && (
                    <div>
                      <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Pricing</p>
                      <div className="space-y-1 text-sm bg-gray-50 rounded-lg p-3">
                        <div className="flex justify-between">
                          <span className="text-gray-600">Total</span>
                          <span className="font-semibold text-gray-900">${total.toFixed(2)}</span>
                        </div>
                        {collectedSomething ? (
                          <>
                            <div className="flex justify-between">
                              {/* deposit_amount accumulates: once the balance
                                  clears it holds everything collected, not the
                                  deposit, so "Deposit Paid" would be a lie. */}
                              <span className="text-gray-600">{settled ? 'Paid in Full' : 'Deposit Paid'}</span>
                              <span className="font-semibold text-green-600">${paid.toFixed(2)}</span>
                            </div>
                            <div className="flex justify-between pt-1 border-t border-gray-200">
                              <span className="text-gray-600">Balance Due</span>
                              <span className={`font-semibold ${balance > 0 ? 'text-red-600' : 'text-gray-500'}`}>${balance.toFixed(2)}</span>
                            </div>
                          </>
                        ) : depositRequired > 0 ? (
                          <div className="flex justify-between">
                            <span className="text-gray-600">Deposit Due</span>
                            <span className="font-semibold text-orange-600">${depositRequired.toFixed(2)}</span>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )}

                  {/* Actions */}
                  <div className="pt-2 space-y-2">
                    {/* Email the customer from the shop mailbox, or stash
                        a draft in Mail › Drafts. */}
                    <QuoteEmailPanel
                      quoteId={q.id}
                      email={customerEmail || ''}
                      prefill={emailPrefill}
                    />
                    {/* Text the customer and read what they text back, in
                        the job the conversation is about. */}
                    <QuoteSmsPanel
                      quoteId={q.id}
                      phone={(q as Quote).customer_phone || (q as Quote).customerPhone || ''}
                      customerName={(q as Quote).customer_name || (q as Quote).customerName || ''}
                    />
                    {!(q as any).design_url && !['completed', 'rejected'].includes(q.status || '') && (
                      <button
                        onClick={async () => {
                          const msg = window.prompt(
                            'Optional note to include in the artwork request email:',
                            '',
                          );
                          if (msg === null) return;
                          try {
                            const res = await fetch(`/api/quotes/admin/${q.id}/request-artwork`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token')}` },
                              body: JSON.stringify({ message: msg || undefined }),
                            });
                            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Request failed');
                            alert('Artwork request sent to ' + customerEmail);
                          } catch (err) {
                            alert('Failed: ' + (err as Error).message);
                          }
                        }}
                        className="w-full py-3 bg-orange-600 text-white font-semibold rounded-lg hover:bg-orange-700"
                      >
                        Request Artwork from Customer
                      </button>
                    )}
                    {(q.status === 'pending' || q.status === 'reviewed' || q.status === 'quoted') && (
                      <button
                        onClick={() => { openPriceModal(q as Quote); setDetailQuote(null); }}
                        className="w-full py-3 bg-purple-600 text-white font-semibold rounded-lg hover:bg-purple-700"
                      >
                        {q.status === 'quoted' ? 'Re-Quote Price' : 'Send Price Quote'}
                      </button>
                    )}
                    {POST_DEPOSIT_STATUSES.includes(q.status || '') && (
                      <button
                        onClick={async () => {
                          const note = window.prompt(
                            'Add a short note for the customer (optional). Will appear in the email body.',
                            '',
                          );
                          if (note === null) return;
                          try {
                            await notifyQuoteUpdate(String(q.id), note || undefined);
                            alert('Updated quote sent to ' + customerEmail + '. No payment was requested.');
                          } catch (err) {
                            alert('Failed: ' + (err as Error).message);
                          }
                        }}
                        className="w-full py-3 bg-purple-600 text-white font-semibold rounded-lg hover:bg-purple-700"
                      >
                        Email Updated Quote (no payment ask)
                      </button>
                    )}
                    {/* The ladder ends in_production -> ready -> completed, and
                        Start Production is offered from every live stage before
                        it (see PRODUCTION_STARTABLE) so the pipeline stamps
                        (in_production_at / ready_at) actually get set —
                        'ready' also auto-emails the balance-due request. */}
                    {/* Procurement shortcuts: a blanks PO prefilled from this
                        quote's line items, and the vendor-send queue for the
                        gang sheet.

                        These used to require status 'approved' or
                        'in_production'. The shop does not actually drive
                        quotes through that ladder — of 157 live quotes
                        exactly one was 'approved' and none were
                        'in_production', while 58 sat at 'quoted', 15
                        'accepted' and 17 'paid' — so the button was
                        invisible on essentially every order, including the
                        paid ones most in need of blanks. It now shows unless
                        the quote is dead, and clicking it only prefills a
                        draft PO; nothing is bought until that is submitted. */}
                    {!['rejected', 'completed'].includes(String(q.status)) && (
                      <div>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            onClick={() => { setPurchasingQuoteId(Number(q.id)); setActiveSection('purchasing'); setDetailQuote(null); }}
                            className="py-3 bg-gray-800 text-white text-sm font-semibold rounded-lg hover:bg-gray-900"
                          >
                            Order Blanks (S&S)
                          </button>
                          <Link
                            to="/admin/vendor-send"
                            className="py-3 bg-gray-800 text-white text-sm font-semibold rounded-lg hover:bg-gray-900 text-center"
                          >
                            Send Gang Sheet
                          </Link>
                        </div>
                        {/* Buying garments for an order the customer has not
                            committed to is a real risk, so say which side of
                            that line this quote is on rather than hiding the
                            button and leaving it unexplained. */}
                        {!['accepted', 'paid', 'approved', 'in_production', 'ready'].includes(String(q.status)) && (
                          <p className="mt-1 text-[11px] text-gray-500">
                            Not accepted yet — opens a draft PO, nothing is ordered until you submit it.
                          </p>
                        )}
                      </div>
                    )}
                    {PRODUCTION_STARTABLE(q.status) && (
                      <button
                        onClick={() => { statusMutation.mutate({ id: q.id, status: 'in_production' }); setDetailQuote(null); }}
                        className="w-full py-3 bg-amber-600 text-white font-semibold rounded-lg hover:bg-amber-700"
                      >
                        Start Production
                      </button>
                    )}
                    {q.status === 'in_production' && (
                      <button
                        onClick={() => { statusMutation.mutate({ id: q.id, status: 'ready' }); setDetailQuote(null); }}
                        className="w-full py-3 bg-emerald-600 text-white font-semibold rounded-lg hover:bg-emerald-700"
                      >
                        Mark Ready{balance > 0 ? ' — emails balance request' : ''}
                      </button>
                    )}
                    {/* The slip that goes in the box or the pickup bag. Any
                        status, so it can be printed ahead of the job or
                        reprinted later; it carries no prices or admin notes. */}
                    <button
                      onClick={() => printQuotePackingSlip(q, q.items || [])}
                      className="w-full py-3 bg-gray-700 text-white font-semibold rounded-lg hover:bg-gray-800 flex items-center justify-center gap-2"
                      title="Prints the customer's packing slip — no prices or internal notes on it"
                    >
                      <Printer className="w-4 h-4" /> Print Packing Slip
                    </button>
                    {/* The order leaves the building: pickup completes with the
                        standard completed email/SMS; ship asks for tracking and
                        emails the customer a tracking link. Both fire the
                        one-shot review request. */}
                    {q.status === 'ready' && (
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          onClick={async () => {
                            if (!confirm('Customer picked this order up? This completes the order.')) return;
                            try {
                              const res = await fetch(`/api/quotes/admin/${q.id}/fulfill`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token')}` },
                                body: JSON.stringify({ method: 'pickup' }),
                              });
                              if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Request failed');
                              queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                              setDetailQuote(null);
                            } catch (err) {
                              alert('Failed: ' + (err as Error).message);
                            }
                          }}
                          className="py-3 bg-blue-600 text-white text-sm font-semibold rounded-lg hover:bg-blue-700"
                        >
                          Mark Picked Up
                        </button>
                        <button
                          onClick={async () => {
                            const tracking = window.prompt('Tracking number (leave blank if none):', '');
                            if (tracking === null) return;
                            const carrier = window.prompt('Carrier (USPS / UPS / FedEx):', 'USPS');
                            if (carrier === null) return;
                            try {
                              const res = await fetch(`/api/quotes/admin/${q.id}/fulfill`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token')}` },
                                body: JSON.stringify({ method: 'ship', tracking_number: tracking || undefined, carrier: carrier || undefined }),
                              });
                              if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Request failed');
                              // The server now reports whether the shipped
                              // email actually went out. It declines to send
                              // when there is no tracking number — this alert
                              // used to claim it had, so nobody knew the
                              // customer still needed telling.
                              const data = await res.json().catch(() => ({}));
                              const info = data?.shipped_email;
                              const WHY: Record<string, string> = {
                                no_tracking: 'there is no tracking number on this order',
                                already_sent: 'the customer was already notified',
                                no_email: 'there is no email address on file',
                                pickup: 'this order is marked for pickup',
                                not_found: 'the order could not be found',
                              };
                              if (info?.sent) {
                                alert('Shipped — tracking email sent to ' + customerEmail);
                              } else {
                                const why = WHY[info?.reason] || info?.reason || 'an unknown reason';
                                alert(`Marked shipped, but NO email was sent — ${why}.\n\nThe customer has not been told. Let them know by hand, or add a tracking number and use Mark Shipped again.`);
                              }
                              queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                              setDetailQuote(null);
                            } catch (err) {
                              alert('Failed: ' + (err as Error).message);
                            }
                          }}
                          className="py-3 bg-indigo-600 text-white text-sm font-semibold rounded-lg hover:bg-indigo-700"
                        >
                          Mark Shipped…
                        </button>
                      </div>
                    )}
                    {q.status === 'ready' && (
                      <button
                        onClick={() => setShipLabelQuote(q)}
                        className="w-full py-3 bg-violet-600 text-white font-semibold rounded-lg hover:bg-violet-700"
                      >
                        Buy Label & Ship (EasyPost)
                      </button>
                    )}
                    {/* "Mark Reviewed" lived here until 2026-10-30. 'reviewed'
                        was a pre-quote triage state that behaved exactly like
                        'pending' everywhere it was checked — not a tab, not a
                        pipeline stage, no trigger hanging off it — so the
                        button only ever moved a quote sideways. The status
                        stays valid server-side for the one historical row. */}
                    {POST_DEPOSIT_STATUSES.includes(q.status || '') && balance > 0 && (
                      <button
                        onClick={() => {
                          sendBalanceRequest(String(q.id))
                            .then(() => alert('Balance request sent to ' + customerEmail))
                            .catch((err: Error) => alert('Failed: ' + err.message));
                        }}
                        className="w-full py-3 bg-green-600 text-white font-semibold rounded-lg hover:bg-green-700"
                      >
                        Request Balance Payment (${balance.toFixed(2)})
                      </button>
                    )}
                    {POST_DEPOSIT_STATUSES.includes(q.status || '') && (
                      <button
                        onClick={() => { statusMutation.mutate({ id: q.id, status: 'completed' }); setDetailQuote(null); }}
                        className="w-full py-3 bg-blue-600 text-white font-semibold rounded-lg hover:bg-blue-700"
                      >
                        Mark as Complete
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Buy Label & Ship — EasyPost rate shopping + purchase for a ready
            order; on success the order is fulfilled and the drawer closes. */}
        {shipLabelQuote && (
          <ShipLabelModal
            quote={shipLabelQuote}
            onClose={() => setShipLabelQuote(null)}
            onShipped={() => {
              setShipLabelQuote(null);
              setDetailQuote(null);
              queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
            }}
          />
        )}

        {/* Mockup Picker Modal — attach an existing Mockup Studio mockup to
            the open quote. Closes the drawer when nothing's open. */}
        {mockupPickerOpen && (mockupPickerFor === 'invoice' || detailQuote) && (() => {
          const filter = mockupPickerSearch.trim().toLowerCase();
          const all = mockupPickerQuery.data || [];
          // Any rendered side makes a mockup pickable. Requiring a front
          // preview hid every back-only and sleeve-only design from the
          // picker, so they could never be attached to a quote at all.
          const withPreview = all.filter((m) => !!(
            m.preview_image_url || m.preview_image_url_back
            || m.preview_image_url_sleeve || m.preview_image_url_sleeve_left
          ));
          const filtered = filter
            ? withPreview.filter((m) =>
                (m.name || '').toLowerCase().includes(filter) ||
                (m.product_name || '').toLowerCase().includes(filter) ||
                (m.customer_name || '').toLowerCase().includes(filter) ||
                (m.customer_email || '').toLowerCase().includes(filter))
            : withPreview;
          return (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[60] p-4" onClick={() => setMockupPickerOpen(false)}>
              <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[90vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
                <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between rounded-t-2xl">
                  <h3 className="font-display font-semibold text-gray-900">{mockupPickerFor === 'invoice' ? 'Add a mockup to this invoice' : mockupPickerFor === 'quote-extra' ? `Add another mockup to Quote #${detailQuote?.id}` : `Attach a mockup to Quote #${detailQuote?.id}`}</h3>
                  <button onClick={() => setMockupPickerOpen(false)} className="text-gray-400 hover:text-gray-600">
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="p-6 space-y-4">
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                      type="text"
                      autoFocus
                      value={mockupPickerSearch}
                      onChange={(e) => setMockupPickerSearch(e.target.value)}
                      placeholder="Search by mockup name, product, or customer…"
                      className="w-full text-sm border border-gray-200 rounded-lg pl-9 pr-3 py-2 bg-white"
                      style={{ fontSize: '16px' }}
                    />
                  </div>
                  {mockupPickerQuery.isLoading && (
                    <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading mockups…</div>
                  )}
                  {!mockupPickerQuery.isLoading && filtered.length === 0 && (
                    <p className="text-sm text-gray-500 italic">No matching mockups with a saved preview.</p>
                  )}
                  <ul className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {filtered.map((m) => (
                      <li key={m.id}>
                        <button
                          type="button"
                          disabled={mockupAttaching}
                          onClick={async () => {
                            if (mockupPickerFor === 'invoice') {
                              if (!m.preview_image_url) return;
                              const entry = { mockup_id: m.id, front: m.preview_image_url, back: (m as { preview_image_url_back?: string | null }).preview_image_url_back ?? null };
                              setInvoiceForm((p) => (!p.mockup_id && !p.mockup_preview_url
                                ? { ...p, mockup_id: m.id, mockup_preview_url: entry.front, mockup_preview_url_back: entry.back }
                                : { ...p, extra_mockups: [...p.extra_mockups, entry] }));
                              setMockupPickerOpen(false);
                              return;
                            }
                            if (!detailQuote) return;
                            setMockupAttaching(true);
                            try {
                              const updated = await attachMockupToQuote(detailQuote.id, { mockup_id: m.id, add_extra: mockupPickerFor === 'quote-extra' });
                              setDetailQuote(updated as Quote);
                              queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                              queryClient.invalidateQueries({ queryKey: ['admin', 'orders'] });
                              toast(`Mockup attached to Quote #${detailQuote.id}`);
                              setMockupPickerOpen(false);
                            } catch (err) {
                              toast((err as Error).message || 'Failed to attach mockup', 'error');
                            } finally {
                              setMockupAttaching(false);
                            }
                          }}
                          className="block w-full text-left rounded-lg border border-gray-200 hover:border-blue-500 hover:ring-2 hover:ring-blue-200 transition bg-white overflow-hidden disabled:opacity-50"
                        >
                          <img src={m.preview_image_url || ''} alt={m.name || `Mockup #${m.id}`} loading="lazy" decoding="async" className="w-full h-32 object-contain bg-gray-50" />
                          <div className="p-2">
                            <p className="text-xs font-medium text-gray-900 truncate">{m.name || `Mockup #${m.id}`}</p>
                            {m.product_name && <p className="text-[11px] text-gray-500 truncate">{m.product_name}</p>}
                            {(m.customer_name || m.customer_email) && (
                              <p className="text-[11px] text-gray-400 truncate">{m.customer_name || m.customer_email}</p>
                            )}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Customer CSV Import Modal */}
        {csvImportOpen && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-auto">
              <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between rounded-t-2xl">
                <h3 className="font-display font-semibold text-gray-900">Import Customers from CSV</h3>
                <button onClick={() => { setCsvImportOpen(false); setCsvRows([]); setCsvResult(null); setCsvError(null); }} className="text-gray-400 hover:text-gray-600">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-6 space-y-4">
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-900">
                  <p className="font-semibold mb-1">CSV Format</p>
                  <p>A header row is optional. Recognised columns: <code className="bg-white px-1 rounded">name</code>, <code className="bg-white px-1 rounded">email</code>, <code className="bg-white px-1 rounded">phone</code> (optional). If no header, columns are read as name, email, phone in that order.</p>
                  <p className="mt-1 font-mono text-[11px]">name,email,phone<br/>Jane Doe,jane@example.com,555-1234</p>
                </div>

                <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-gray-300 rounded-xl p-8 cursor-pointer hover:border-red-400 hover:bg-red-50/40 transition">
                  <Upload className="w-8 h-8 text-gray-400" />
                  <span className="text-sm font-medium text-gray-700">Click to pick a CSV file</span>
                  <span className="text-xs text-gray-500">or drop one here</span>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    className="hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) handleCsvFile(f); }}
                  />
                </label>

                {csvError && (
                  <div className="bg-red-50 text-red-700 text-sm rounded-lg p-3">{csvError}</div>
                )}

                {csvRows.length > 0 && !csvResult && (
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-sm font-semibold text-gray-900">Preview — {csvRows.length} row{csvRows.length === 1 ? '' : 's'} ready</p>
                      <button onClick={() => setCsvRows([])} className="text-xs text-gray-500 hover:text-gray-700">Clear</button>
                    </div>
                    <label className="flex items-start gap-2 mb-2 text-xs text-gray-700">
                      <input
                        type="checkbox"
                        checked={csvUpdateExisting}
                        onChange={(e) => setCsvUpdateExisting(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>
                        <span className="font-medium">Update existing customers</span> — if email matches an existing customer, update their name/phone instead of skipping.
                      </span>
                    </label>
                    <div className="border border-gray-200 rounded-lg overflow-auto max-h-64">
                      <table className="w-full text-sm">
                        <thead className="bg-gray-50 text-left text-gray-500 sticky top-0">
                          <tr>
                            <th className="px-3 py-2 font-medium">#</th>
                            <th className="px-3 py-2 font-medium">Name</th>
                            <th className="px-3 py-2 font-medium">Email</th>
                            <th className="px-3 py-2 font-medium">Phone</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {csvRows.slice(0, 100).map((r, i) => (
                            <tr key={i}>
                              <td className="px-3 py-1.5 text-gray-400">{i + 1}</td>
                              <td className="px-3 py-1.5">{r.name}</td>
                              <td className="px-3 py-1.5">{r.email}</td>
                              <td className="px-3 py-1.5 text-gray-500">{r.phone || ''}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {csvRows.length > 100 && (
                        <p className="px-3 py-2 text-xs text-gray-500 bg-gray-50 border-t border-gray-200">…and {csvRows.length - 100} more</p>
                      )}
                    </div>
                  </div>
                )}

                {csvResult && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-4 gap-2">
                      <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-center">
                        <div className="text-2xl font-bold text-green-700">{csvResult.created}</div>
                        <div className="text-xs text-green-600">Created</div>
                      </div>
                      <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-center">
                        <div className="text-2xl font-bold text-blue-700">{csvResult.updated || 0}</div>
                        <div className="text-xs text-blue-600">Updated</div>
                      </div>
                      <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 text-center">
                        <div className="text-2xl font-bold text-yellow-700">{csvResult.skipped}</div>
                        <div className="text-xs text-yellow-600">Skipped</div>
                      </div>
                      <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-center">
                        <div className="text-2xl font-bold text-red-700">{csvResult.failed}</div>
                        <div className="text-xs text-red-600">Failed</div>
                      </div>
                    </div>
                    {(csvResult.skipped + csvResult.failed) > 0 && (
                      <details className="border border-gray-200 rounded-lg">
                        <summary className="px-3 py-2 text-sm text-gray-700 cursor-pointer">Details</summary>
                        <div className="max-h-64 overflow-auto text-xs">
                          {csvResult.results.filter((r) => r.status !== 'created').map((r, i) => (
                            <div key={i} className={`px-3 py-1.5 border-t border-gray-100 ${r.status === 'error' ? 'text-red-700' : 'text-yellow-700'}`}>
                              Row {r.row} ({r.email}): {r.status}{r.message ? ` — ${r.message}` : ''}
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                )}

                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => { setCsvImportOpen(false); setCsvRows([]); setCsvResult(null); setCsvError(null); }}
                    className="flex-1 px-4 py-2.5 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50"
                  >
                    {csvResult ? 'Close' : 'Cancel'}
                  </button>
                  {!csvResult && (
                    <button
                      type="button"
                      onClick={handleBulkImport}
                      disabled={csvImporting || csvRows.length === 0}
                      className="flex-1 flex items-center justify-center gap-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white px-4 py-2.5 rounded-lg text-sm font-medium"
                    >
                      {csvImporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                      Import {csvRows.length} customer{csvRows.length === 1 ? '' : 's'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Product dossier modal (Products list) */}
        {detailProductId && (
          <ProductDetailModal productId={detailProductId} onClose={() => setDetailProductId(null)} />
        )}

        {/* Send Price Modal */}
        {priceModalQuote && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            {/* Widens when the line-item editor is open: at max-w-lg the
                product picker, color, and size columns were squeezed to the
                point of truncating names and clipping the suggestion list. */}
            <div className={`bg-white rounded-2xl w-full max-h-[90vh] overflow-auto ${priceItemsOpen ? 'max-w-4xl' : 'max-w-lg'}`}>
              <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between rounded-t-2xl">
                <h3 className="font-display font-semibold text-gray-900">Send Price Quote</h3>
                <button
                  onClick={() => setPriceModalQuote(null)}
                  className="text-gray-400 hover:text-gray-600 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6">
                {/* Quote Summary with Design */}
                <div className="bg-gray-50 rounded-lg p-4 mb-6">
                  <div className="flex gap-4">
                    {/* Design image — show the flattened mockup if we have
                        one; the raw design_url is still the click-through. */}
                    {(priceModalQuote.mockup_image_url || priceModalQuote.design_url) && (
                      <div className="flex-shrink-0">
                        <a
                          href={priceModalQuote.design_url || priceModalQuote.mockup_image_url || '#'}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <img
                            src={priceModalQuote.mockup_image_url || priceModalQuote.design_url || ''}
                            alt="Customer design"
                            className={`w-28 h-28 rounded-lg object-contain cursor-pointer hover:ring-2 hover:ring-blue-400 transition ${ART_TILE}`}
                          />
                          <span className="text-[10px] text-blue-600 mt-1 block text-center">Click to enlarge</span>
                        </a>
                        {priceModalQuote.extra_design_urls && priceModalQuote.extra_design_urls.length > 0 && (
                          <div className="mt-2 flex gap-1 flex-wrap w-28">
                            {priceModalQuote.extra_design_urls.map((u, i) => (
                              <a key={`${u}-${i}`} href={u} target="_blank" rel="noopener noreferrer" className="block">
                                <img
                                  src={u}
                                  alt={`Extra design ${i + 1}`}
                                  className={`w-12 h-12 rounded object-contain hover:ring-2 hover:ring-blue-400 transition ${ART_TILE}`}
                                />
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="flex-1">
                      <p className="text-sm font-medium text-gray-900">{priceModalQuote.customerName || priceModalQuote.customer_name}</p>
                      <p className="text-sm text-gray-500">{priceModalQuote.customerEmail || priceModalQuote.customer_email}</p>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-sm text-gray-600">
                        <span>Product: {priceModalQuote.productName || priceModalQuote.product_name || 'N/A'}</span>
                        <span>Qty: {priceModalQuote.quantity}</span>
                        {priceModalQuote.color && (
                          <span>Color: {priceModalQuote.color}</span>
                        )}
                      </div>
                      {priceModalQuote.date_needed && (
                        <p className="text-xs text-orange-600 font-medium mt-1">
                          Needed by: {new Date(priceModalQuote.date_needed).toLocaleDateString()}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Product / line-items editor — the same editor as the quote
                    detail drawer, embedded here so a "Custom: Other" quote can
                    be linked to a real catalog product without leaving the
                    pricing flow. Auto-opens when no product is attached. */}
                <div className="border border-gray-200 rounded-lg bg-amber-50/40 mb-6">
                  <button
                    type="button"
                    onClick={() => setPriceItemsOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-4 py-2.5 text-sm font-semibold text-amber-900"
                  >
                    <span>
                      🏷️ Product &amp; Line Items
                      {!(priceModalQuote.items ?? []).some((it) => it.product_id) && (
                        <span className="ml-2 text-xs font-medium text-orange-600">no catalog product linked</span>
                      )}
                    </span>
                    <ChevronDown className={`w-4 h-4 transition-transform ${priceItemsOpen ? 'rotate-180' : ''}`} />
                  </button>
                  {priceItemsOpen && (
                    <div className="border-t border-gray-200 p-4 bg-white rounded-b-lg">
                      <QuoteItemsEditor
                        quote={priceModalQuote}
                        onSaved={(updated) => {
                          setPriceModalQuote(updated);
                          setSizeMarkups((prev) => {
                            // Reseed for any new sizes, keep what's typed.
                            const seeded = initialMarkups(updated);
                            for (const k of Object.keys(prev)) {
                              if (prev[k] && prev[k] !== '' && k in seeded) seeded[k] = prev[k];
                            }
                            return seeded;
                          });
                          setCostColor(updated.color || '');
                          void fetchLiveCost('', updated.color || '', updated.id);
                          queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
                          queryClient.invalidateQueries({ queryKey: ['admin', 'orders'] });
                        }}
                      />
                    </div>
                  )}
                </div>

                {/* S&S Wholesale Pricing Info */}
                <SSPricingInfo productName={priceModalQuote.product_name || priceModalQuote.productName || ''} quantity={priceModalQuote.quantity} printAreas={priceModalQuote.print_areas} />

                <form onSubmit={handleSendPrice} className="space-y-4">
                  {/* Gang-sheet-based price calculator */}
                  <div className="border border-gray-200 rounded-lg bg-blue-50/40">
                    <button
                      type="button"
                      onClick={() => setCalcOpen((v) => !v)}
                      className="w-full flex items-center justify-between px-4 py-2.5 text-sm font-semibold text-blue-900"
                    >
                      <span>🧮 Calculate from Gang Sheet</span>
                      <ChevronDown className={`w-4 h-4 transition-transform ${calcOpen ? 'rotate-180' : ''}`} />
                    </button>
                    {calcOpen && (
                      <div className="border-t border-gray-200 p-4 space-y-3">
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs text-gray-500 mb-1">Graphic Width (in)</label>
                            <input type="number" step="0.25" min="0.5" value={calcGraphicW} onChange={(e) => setCalcGraphicW(e.target.value)} className="w-full px-2 py-1.5 text-sm border border-gray-300 rounded" />
                          </div>
                          <div>
                            <label className="block text-xs text-gray-500 mb-1">Graphic Height (in)</label>
                            <input type="number" step="0.25" min="0.5" value={calcGraphicH} onChange={(e) => setCalcGraphicH(e.target.value)} className="w-full px-2 py-1.5 text-sm border border-gray-300 rounded" />
                          </div>
                          <div>
                            <label className="block text-xs text-gray-500 mb-1">Rush Tier</label>
                            <select value={calcTier} onChange={(e) => setCalcTier(e.target.value as 'standard' | 'rush' | 'hotRush')} className="w-full px-2 py-1.5 text-sm border border-gray-300 rounded">
                              <option value="standard">Standard ($6/ft)</option>
                              <option value="rush">Rush ($8/ft)</option>
                              <option value="hotRush">Hot Rush ($12/ft)</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs text-gray-500 mb-1">Setup Fee ($)</label>
                            <input type="number" step="0.01" min="0" value={calcSetupFee} onChange={(e) => setCalcSetupFee(e.target.value)} className="w-full px-2 py-1.5 text-sm border border-gray-300 rounded" />
                          </div>
                          <div>
                            <label className="block text-xs text-gray-500 mb-1">Tax Rate (%)</label>
                            <input type="number" step="0.01" min="0" value={calcTaxRate} onChange={(e) => setCalcTaxRate(e.target.value)} className="w-full px-2 py-1.5 text-sm border border-gray-300 rounded" />
                          </div>
                          <div className="flex items-end">
                            <button
                              type="button"
                              onClick={handleCalculateFromGangSheet}
                              disabled={calcLoading}
                              className="w-full px-3 py-2 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded disabled:opacity-50 flex items-center justify-center gap-2"
                            >
                              {calcLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                              Calculate & Apply
                            </button>
                          </div>
                        </div>
                        <p className="text-[10px] text-gray-500">
                          Uses the quote's product (base price + price breaks), gang-sheet feet needed
                          for {priceModalQuote.quantity} graphics, plus the fees below. Design fee and
                          shipping pull from the "Additional Fees" fields. Per-garment price is set to
                          total / quantity.
                        </p>
                        {calcError && (
                          <div className="bg-red-50 text-red-700 text-xs rounded p-2">{calcError}</div>
                        )}
                        {calcBreakdown && (
                          <div className="bg-white border border-gray-200 rounded p-3 text-xs space-y-1">
                            <div className="flex justify-between"><span>Product ({calcBreakdown.breakdown.product.quantity} × ${calcBreakdown.breakdown.product.unit_price.toFixed(2)})</span><span>${calcBreakdown.breakdown.product.subtotal.toFixed(2)}</span></div>
                            <div className="flex justify-between"><span>Gang sheet ({calcBreakdown.breakdown.gang_sheet.feet_needed} ft × ${calcBreakdown.breakdown.gang_sheet.rate_per_foot}/ft)</span><span>${calcBreakdown.breakdown.gang_sheet.subtotal.toFixed(2)}</span></div>
                            <div className="text-[10px] text-gray-500 italic">  {calcBreakdown.breakdown.gang_sheet.copies_across} across × {calcBreakdown.breakdown.gang_sheet.rows_per_foot} per ft = {calcBreakdown.breakdown.gang_sheet.copies_per_foot}/ft</div>
                            <div className="flex justify-between"><span>Setup fee</span><span>${calcBreakdown.breakdown.setup_fee.toFixed(2)}</span></div>
                            <div className="flex justify-between"><span>Design fee</span><span>${calcBreakdown.breakdown.design_fee.toFixed(2)}</span></div>
                            <div className="flex justify-between"><span>Tax ({calcBreakdown.breakdown.tax_rate}% on ${calcBreakdown.breakdown.taxable_subtotal.toFixed(2)})</span><span>${calcBreakdown.breakdown.tax.toFixed(2)}</span></div>
                            <div className="flex justify-between"><span>Shipping</span><span>${calcBreakdown.breakdown.shipping.toFixed(2)}</span></div>
                            <div className="flex justify-between font-bold text-gray-900 pt-1 border-t border-gray-200 mt-1">
                              <span>Total</span><span>${calcBreakdown.total.toFixed(2)}</span>
                            </div>
                            <div className="text-[10px] text-gray-500 text-right">Per unit: ${(calcBreakdown.total / calcBreakdown.breakdown.product.quantity).toFixed(2)}</div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Per-size pricing table */}
                  <div>
                    <label className="block text-sm font-semibold text-gray-900 mb-2">Price Per Garment (by size)</label>
                    <p className="text-xs text-gray-500 mb-3">Set the customer price per item for each size (includes garment + printing).</p>
                    <div className="border border-gray-200 rounded-lg overflow-hidden">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="bg-gray-50 text-left text-gray-500">
                            <th className="px-4 py-2 font-medium">Size</th>
                            <th className="px-4 py-2 font-medium">Qty</th>
                            <th className="px-4 py-2 font-medium">Price/Item</th>
                            <th className="px-4 py-2 font-medium text-right">Subtotal</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {(() => {
                            const sizeQtys = sizeMapForQuote(priceModalQuote);
                            return Object.entries(sizeMarkups).map(([size, price]) => {
                            const qty = Number(sizeQtys[size] || 0);
                            const perItem = parseFloat(price) || 0;
                            return (
                              <tr key={size}>
                                <td className="px-4 py-2 font-medium text-gray-900">{size}</td>
                                <td className="px-4 py-2 text-gray-600">{qty}</td>
                                <td className="px-4 py-2">
                                  <div className="relative w-24">
                                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      value={price}
                                      onChange={(e) => setSizeMarkups(prev => ({ ...prev, [size]: e.target.value }))}
                                      className="w-full pl-5 pr-2 py-1.5 rounded border border-gray-300 text-sm focus:border-red-500 focus:outline-none"
                                      placeholder="0.00"
                                    />
                                  </div>
                                </td>
                                <td className="px-4 py-2 text-right font-medium text-gray-900">${(perItem * qty).toFixed(2)}</td>
                              </tr>
                            );
                          });
                          })()}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Additional fees */}
                  <div>
                    <label className="block text-sm font-semibold text-gray-900 mb-2">Additional Fees</label>
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Artwork Fee</label>
                        <div className="relative">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                          <input type="number" step="0.01" min="0" value={priceDesignFee} onChange={(e) => setPriceDesignFee(e.target.value)} className="w-full pl-5 pr-2 py-2 rounded-lg border border-gray-300 text-sm focus:border-red-500 focus:outline-none" placeholder="0" />
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Rush Fee</label>
                        <div className="relative">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                          <input type="number" step="0.01" min="0" value={priceRushFee} onChange={(e) => setPriceRushFee(e.target.value)} className="w-full pl-5 pr-2 py-2 rounded-lg border border-gray-300 text-sm focus:border-red-500 focus:outline-none" placeholder="0" />
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Shipping</label>
                        <div className="relative">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                          <input type="number" step="0.01" min="0" value={priceShipping} onChange={(e) => setPriceShipping(e.target.value)} className="w-full pl-5 pr-2 py-2 rounded-lg border border-gray-300 text-sm focus:border-red-500 focus:outline-none" placeholder="0" />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Live blank cost + margin */}
                  <div className="bg-blue-50/60 border border-blue-100 rounded-lg p-3">
                    <label className="block text-sm font-semibold text-gray-900 mb-2">Live Blank Cost (S&amp;S)</label>
                    <div className="flex gap-2 mb-2">
                      <input value={costStyleQ} onChange={(e) => setCostStyleQ(e.target.value)} placeholder="Style # or name (e.g. 18500)"
                        className="flex-1 min-w-0 px-2 py-1.5 rounded-lg border border-gray-300 text-xs" />
                      <input value={costColor} onChange={(e) => setCostColor(e.target.value)} placeholder="Color"
                        className="w-28 px-2 py-1.5 rounded-lg border border-gray-300 text-xs" />
                      <button type="button" onClick={() => void fetchLiveCost(costStyleQ, costColor)} disabled={costLoading}
                        className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50">
                        {costLoading ? '…' : 'Fetch'}
                      </button>
                    </div>
                    {costError && <p className="text-xs text-red-600">{costError}</p>}
                    {costData && (() => {
                      const sizeQtys = sizeMapForQuote(priceModalQuote);
                      const saleExp = Object.values(costData.sizes).find((v) => v.sale_expires)?.sale_expires;
                      const soon = saleExp && (new Date(saleExp).getTime() - Date.now()) < 4 * 86400000;
                      let blanksTotal = 0; let marginTotal = 0; let priced = 0; let unmatched: string[] = [];
                      const rows = Object.entries(sizeQtys).map(([size, qty]) => {
                        const cost = costForSize(size);
                        const sell = parseFloat(sizeMarkups[size] || '0');
                        if (cost == null) { unmatched.push(size); return null; }
                        blanksTotal += cost * Number(qty);
                        marginTotal += (sell - cost) * Number(qty);
                        priced += Number(qty);
                        return (
                          <div key={size} className="flex justify-between text-xs text-gray-700">
                            <span>{size} × {qty} — cost ${cost.toFixed(2)}</span>
                            <span className={sell - cost >= 0 ? 'text-green-700 font-semibold' : 'text-red-600 font-semibold'}>
                              {sell > 0 ? `margin $${(sell - cost).toFixed(2)}/pc` : '—'}
                            </span>
                          </div>
                        );
                      });
                      return (
                        <div className="space-y-1">
                          <p className="text-[11px] text-gray-500">
                            {costData.style.brand} {costData.style.name} ({costData.style.style_number})
                            {costData.resolved_from && costData.resolved_from !== 'manual' && (
                              <span className="text-blue-600"> · from {costData.resolved_from}</span>
                            )}
                          </p>
                          {rows}
                          {unmatched.length > 0 && <p className="text-[10px] text-gray-400">No S&amp;S size match for: {unmatched.join(', ')}</p>}
                          {priced > 0 && (
                            <div className="flex justify-between text-xs font-bold border-t border-blue-100 pt-1 mt-1">
                              <span>Blanks ${blanksTotal.toFixed(2)}</span>
                              <span className={marginTotal >= 0 ? 'text-green-700' : 'text-red-600'}>Gross margin ${marginTotal.toFixed(2)}</span>
                            </div>
                          )}
                          {saleExp && (
                            <p className={`text-[10px] ${soon ? 'text-amber-700 font-semibold' : 'text-gray-400'}`}>
                              {soon ? '⚠ ' : ''}Sale pricing expires {saleExp}
                            </p>
                          )}
                          <p className="text-[10px] text-gray-400">Margin is before print/labor. Live from S&amp;S at your account pricing.</p>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Discount */}
                  <div>
                    <label className="block text-sm font-semibold text-gray-900 mb-2">Discount</label>
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Percent off</label>
                        <div className="relative">
                          <input type="number" step="1" min="0" max="100" value={priceDiscountPct} onChange={(e) => setPriceDiscountPct(e.target.value)} className="w-full pl-2 pr-6 py-2 rounded-lg border border-gray-300 text-sm focus:border-red-500 focus:outline-none" placeholder="0" />
                          <span className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">%</span>
                        </div>
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs text-gray-500 mb-1">Reason (shows on the quote)</label>
                        <select value={priceDiscountReason} onChange={(e) => setPriceDiscountReason(e.target.value)} className="w-full px-2 py-2 rounded-lg border border-gray-300 text-sm focus:border-red-500 focus:outline-none">
                          <option value="">— select reason —</option>
                          {['Advertised Sale', 'School Discount', 'Church Discount', 'Team Discount', 'Nonprofit Discount', 'First-Time Customer', 'Repeat Customer', 'Referral', 'Price Match', 'Bulk Order', 'Manager Discount'].map((r) => <option key={r} value={r}>{r}</option>)}
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Tax */}
                  <label className="flex items-center gap-2 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      checked={priceTaxExempt}
                      onChange={(e) => setPriceTaxExempt(e.target.checked)}
                      className="h-4 w-4 rounded border-gray-300"
                    />
                    Tax-exempt (school, nonprofit, etc.) — skip the {(TAX_RATE * 100).toFixed(2)}% sales tax
                  </label>

                  {/* Total Preview */}
                  {(() => {
                    const sizeQtys = sizeMapForQuote(priceModalQuote);
                    let garmentTotal = 0;
                    for (const [size, qty] of Object.entries(sizeQtys)) {
                      garmentTotal += (parseFloat(sizeMarkups[size] || '0')) * Number(qty);
                    }
                    const designFee = parseFloat(priceDesignFee) || 0;
                    const rushFee = parseFloat(priceRushFee) || 0;
                    const shipping = parseFloat(priceShipping) || 0;
                    // Must stay in step with handleSendPrice — this preview is
                    // the only place the admin sees the number before it goes out.
                    const lineFees = feeLinesForQuote(priceModalQuote);
                    const lineFeesTotal = lineFees.reduce((sum, f) => sum + f.amount, 0);
                    const discountPct = Math.min(100, Math.max(0, parseFloat(priceDiscountPct) || 0));
                    const discountAmount = Math.round((garmentTotal + designFee + rushFee + lineFeesTotal) * discountPct) / 100;
                    const preTax = garmentTotal + designFee + rushFee + lineFeesTotal - discountAmount + shipping;
                    const tax = priceTaxExempt ? 0 : Math.round(preTax * TAX_RATE * 100) / 100;
                    const total = preTax + tax;
                    return (
                      <div className="bg-gray-900 rounded-lg p-4">
                        <div className="flex justify-between text-sm text-gray-400 mb-1">
                          <span>Garments subtotal</span><span className="text-white">${garmentTotal.toFixed(2)}</span>
                        </div>
                        {lineFees.map((f, i) => (
                          <div key={i} className="flex justify-between text-sm text-gray-400">
                            <span className="truncate pr-2">{f.name}</span><span className="text-white shrink-0">${f.amount.toFixed(2)}</span>
                          </div>
                        ))}
                        {designFee > 0 && <div className="flex justify-between text-sm text-gray-400"><span>Artwork fee</span><span className="text-white">${designFee.toFixed(2)}</span></div>}
                        {rushFee > 0 && <div className="flex justify-between text-sm text-gray-400"><span>Rush fee</span><span className="text-white">${rushFee.toFixed(2)}</span></div>}
                        {discountAmount > 0 && <div className="flex justify-between text-sm text-green-400"><span>{priceDiscountReason || 'Discount'} ({discountPct}%)</span><span>−${discountAmount.toFixed(2)}</span></div>}
                        {shipping > 0 && <div className="flex justify-between text-sm text-gray-400"><span>Shipping</span><span className="text-white">${shipping.toFixed(2)}</span></div>}
                        {priceTaxExempt ? (
                          <div className="flex justify-between text-sm text-gray-500"><span>Sales tax</span><span className="italic">Exempt</span></div>
                        ) : tax > 0 && (
                          <div className="flex justify-between text-sm text-gray-400"><span>Sales tax ({(TAX_RATE * 100).toFixed(2)}%)</span><span className="text-white">${tax.toFixed(2)}</span></div>
                        )}
                        <div className="border-t border-gray-700 mt-2 pt-2 flex justify-between">
                          <span className="text-sm font-bold text-white">Total</span>
                          <span className="text-xl font-bold text-white">${total.toFixed(2)}</span>
                        </div>
                        <div className="text-center text-sm text-gray-400 mt-1">50% deposit: ${(total * 0.5).toFixed(2)}</div>
                      </div>
                    );
                  })()}

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Personal Message (optional)</label>
                    <textarea
                      value={priceMessage}
                      onChange={(e) => setPriceMessage(e.target.value)}
                      className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none transition resize-none"
                      rows={3}
                      placeholder="Add a personal note to the customer..."
                    />
                  </div>

                  {sendPriceMutation.isError && (
                    <div className="bg-red-50 text-red-700 text-sm rounded-lg p-3">
                      Failed to send price quote. Please try again.
                    </div>
                  )}

                  <div className="flex gap-3">
                    <button
                      type="button"
                      onClick={() => setPriceModalQuote(null)}
                      className="flex-1 px-4 py-2.5 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={sendPriceMutation.isPending || Object.values(sizeMarkups).every(v => !v || parseFloat(v) === 0)}
                      className="flex-1 flex items-center justify-center gap-2 bg-red-600 hover:bg-red-700 text-white px-4 py-2.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
                    >
                      {sendPriceMutation.isPending ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                      Send Quote to Customer
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Toast container */}
      {toasts.length > 0 && (
        <div className="fixed bottom-6 right-6 z-[100] flex flex-col gap-2 max-w-sm">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`px-4 py-3 rounded-lg shadow-lg text-sm font-medium ${
                t.tone === 'success'
                  ? 'bg-gray-900 text-white'
                  : 'bg-red-600 text-white'
              }`}
            >
              {t.message}
            </div>
          ))}
        </div>
      )}

      {/* Add Product modal */}
      {showAddProduct && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4">
          <form onSubmit={submitAddProduct} className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-display font-semibold text-gray-900">Add Custom Product</h3>
              <button type="button" onClick={() => setShowAddProduct(false)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-700 block mb-1">Name *</label>
              <input
                type="text" required autoFocus
                value={addProductForm.name}
                onChange={(e) => setAddProductForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="e.g. Vinyl Stickers — 3in"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-gray-700 block mb-1">Category</label>
                <input
                  type="text"
                  value={addProductForm.category}
                  onChange={(e) => setAddProductForm((p) => ({ ...p, category: e.target.value }))}
                  placeholder="Custom"
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none"
                />
              </div>
              <div>
                <label className="text-xs font-medium text-gray-700 block mb-1">Price per item</label>
                <input
                  type="number" step="0.01" min="0"
                  value={addProductForm.price}
                  onChange={(e) => setAddProductForm((p) => ({ ...p, price: e.target.value }))}
                  placeholder="0.00"
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none"
                />
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-700 block mb-1">Description (optional)</label>
              <textarea
                rows={2}
                value={addProductForm.description}
                onChange={(e) => setAddProductForm((p) => ({ ...p, description: e.target.value }))}
                placeholder="Short description shown to customers"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none resize-none"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-gray-700 block mb-1">Product image (optional)</label>
              <div className="flex items-start gap-3">
                {addProductForm.image_url ? (
                  <div className="relative">
                    <img
                      src={addProductForm.image_url}
                      alt="Product preview"
                      className="w-20 h-20 object-cover rounded-lg border border-gray-200"
                    />
                    <button
                      type="button"
                      onClick={() => setAddProductForm((p) => ({ ...p, image_url: '' }))}
                      className="absolute -top-2 -right-2 bg-white border border-gray-300 rounded-full p-0.5 text-gray-500 hover:text-red-600 shadow"
                      aria-label="Remove image"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="w-20 h-20 rounded-lg border-2 border-dashed border-gray-300 flex items-center justify-center text-gray-400">
                    <Upload className="w-6 h-6" />
                  </div>
                )}
                <div className="flex-1 space-y-2">
                  <input
                    ref={addProductFileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleAddProductImageFile(f);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => addProductFileInputRef.current?.click()}
                    disabled={addProductUploading}
                    className="w-full px-3 py-2 text-sm font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {addProductUploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                    {addProductUploading ? 'Uploading…' : addProductForm.image_url ? 'Replace image' : 'Upload image'}
                  </button>
                  <input
                    type="url"
                    value={addProductForm.image_url}
                    onChange={(e) => setAddProductForm((p) => ({ ...p, image_url: e.target.value }))}
                    placeholder="…or paste an image URL"
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-xs focus:border-red-500 focus:ring-2 focus:ring-red-500/20 focus:outline-none"
                  />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowAddProduct(false)} className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-lg transition-colors">
                Cancel
              </button>
              <button type="submit" disabled={addProductSaving} className="px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors disabled:opacity-50 flex items-center gap-2">
                {addProductSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                {addProductSaving ? 'Saving…' : 'Add Product'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reassign owner modal */}
      {reassignDesign && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4">
          <form
            onSubmit={(e) => { e.preventDefault(); submitReassign(); }}
            className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-display font-semibold text-gray-900">Reassign owner</h3>
              <button type="button" onClick={() => setReassignDesign(null)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-gray-500">
              Currently owned by <strong className="text-gray-900">{reassignDesign.currentOwner}</strong>. Enter the email of the customer this design should belong to.
            </p>
            <input
              type="email" required autoFocus
              value={reassignEmail}
              onChange={(e) => setReassignEmail(e.target.value)}
              placeholder="customer@example.com"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 focus:outline-none"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setReassignDesign(null)} className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-lg transition-colors">
                Cancel
              </button>
              <button
                type="submit" disabled={reassignBusy || !reassignEmail.trim()}
                className="px-4 py-2 text-sm font-medium text-white bg-amber-600 hover:bg-amber-700 rounded-lg transition-colors disabled:opacity-50 flex items-center gap-2"
              >
                {reassignBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                {reassignBusy ? 'Saving…' : 'Reassign'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Destructive confirm modal */}
      {confirmRequest && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-xl">
            <p className="text-sm text-gray-900 mb-5 whitespace-pre-line">{confirmRequest.message}</p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => { confirmRequest.resolve(false); setConfirmRequest(null); }}
                className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => { confirmRequest.resolve(true); setConfirmRequest(null); }}
                className={`px-4 py-2 text-sm font-medium text-white rounded-lg transition-colors ${
                  confirmRequest.danger ? 'bg-red-600 hover:bg-red-700' : 'bg-gray-900 hover:bg-gray-800'
                }`}
                autoFocus
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- Sub-components ---------- */

// Renders a bare-graphic preview for a Customer Design tile by drawing the
// design elements onto a transparent canvas. Falls back to a hosted graphic
// URL if one is set. Falls back to a Palette icon if there's no graphic data
// at all. NEVER renders the product backdrop — that's by design (Customer
// Designs is graphics-only).
// True product composite for studio-saved designs: the product photo with
// the design elements overlaid at their saved coordinates — the same view
// the studio showed. Falls back to the art-only canvas render (below) for
// rows without a product photo or with unsupported element types only.
function DesignProductComposite({ design, alt }: { design: CustomerDesign; alt: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [boxW, setBoxW] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setBoxW(node.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);
  type El = {
    type?: string; x?: number; y?: number; width?: number; content?: string;
    fontSize?: number; color?: string; fontFamily?: string; rotation?: number;
    textAlign?: string; side?: string; lineHeight?: number; letterSpacing?: number;
  };
  const els = ((design.elements || []) as El[]).filter((e) => (e?.side ?? 'front') === 'front');
  return (
    <div ref={ref} className="absolute inset-0 overflow-hidden">
      <img src={design.product_image!} alt={alt} className="absolute inset-0 w-full h-full object-contain" />
      {boxW > 0 && els.map((e, i) => {
        const base: React.CSSProperties = {
          position: 'absolute',
          left: `${e.x ?? 0}%`,
          top: `${e.y ?? 0}%`,
          width: `${e.width ?? 20}%`,
          transform: e.rotation ? `rotate(${e.rotation}deg)` : undefined,
        };
        if (e.type === 'text' && e.content) {
          return (
            <span
              key={i}
              style={{
                ...base,
                display: 'block',
                whiteSpace: 'pre',
                fontSize: `${((e.fontSize ?? 24) * boxW) / 800}px`,
                color: e.color ?? '#000',
                fontFamily: e.fontFamily ?? 'Inter',
                fontWeight: 700,
                textAlign: (e.textAlign as React.CSSProperties['textAlign']) ?? 'center',
                lineHeight: e.lineHeight ?? 1.2,
                letterSpacing: e.letterSpacing != null ? `${e.letterSpacing}em` : undefined,
              }}
            >
              {e.content}
            </span>
          );
        }
        if (e.type === 'image' && e.content && /^https?:/.test(e.content)) {
          return <img key={i} src={e.content} alt="" style={base} loading="lazy" />;
        }
        return null;
      })}
    </div>
  );
}

function DesignThumbnail({ design, alt }: { design: CustomerDesign; alt: string }) {
  const [renderedUrl, setRenderedUrl] = useState<string | null>(null);
  const elementsKey = useMemo(
    () => JSON.stringify(design.elements ?? []),
    [design.elements],
  );
  const directUrl = design.thumbnail || (design.source === 'quote' || design.source === 'mockup' ? design.print_url : null);
  // Studio saves know their product photo + element coordinates — show the
  // real product composite instead of artwork floating on white.
  const showComposite =
    design.source === 'design' && !!design.product_image &&
    Array.isArray(design.elements) && design.elements.length > 0;

  useEffect(() => {
    if (showComposite) return; // composite path renders live, no canvas needed
    if (directUrl) return; // No need to render — we have a hosted graphic.
    const els = (design.elements || []) as { type?: string; x?: number; y?: number; width?: number; content?: string; fontSize?: number; color?: string; fontFamily?: string; rotation?: number; textAlign?: string; side?: string }[];
    if (!Array.isArray(els) || els.length === 0) return;

    let cancelled = false;
    const run = async () => {
      const SIZE = 480;
      const canvas = document.createElement('canvas');
      canvas.width = SIZE;
      canvas.height = SIZE;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, SIZE, SIZE);

      // Render only the 'front' side (or untagged elements). Admin can
      // switch to back/sleeve via Edit in Studio.
      const frontEls = els.filter((e) => (e.side ?? 'front') === 'front');

      // Pre-resolve image natural dimensions so we can include them in the
      // bounding box computation. (Text height is fontSize-based, no async.)
      type Resolved = {
        el: (typeof frontEls)[number];
        img?: HTMLImageElement;
        // bbox in percent space (0..100), in the same coords as element.x/y
        bx: number; by: number; bw: number; bh: number;
        // Optional source-rect in [0..1] fractions of the image's natural
        // size. When set, we use the 9-arg drawImage to draw only this
        // sub-region — that way the trimmed bbox isn't filled with the
        // image's transparent padding.
        srcRect?: { x: number; y: number; w: number; h: number };
      };
      // Detect the bbox of non-transparent pixels in an image so we can
      // ignore the whitespace customers' source PNGs often have around the
      // actual artwork. Returns fractions in [0..1] of the image's natural
      // dimensions, or null if the canvas read is blocked (CORS) or the
      // image is fully transparent.
      function detectVisibleBbox(img: HTMLImageElement): { x: number; y: number; w: number; h: number } | null {
        try {
          const tc = document.createElement('canvas');
          tc.width = img.naturalWidth;
          tc.height = img.naturalHeight;
          const tctx = tc.getContext('2d');
          if (!tctx) return null;
          tctx.drawImage(img, 0, 0);
          const data = tctx.getImageData(0, 0, tc.width, tc.height).data;
          // Sample every 4th pixel for speed; threshold alpha at 10 to ignore
          // antialiased fringes that read as nearly-transparent.
          const step = 4;
          let minX = tc.width, minY = tc.height, maxX = 0, maxY = 0;
          let hit = false;
          for (let y = 0; y < tc.height; y += step) {
            for (let x = 0; x < tc.width; x += step) {
              const a = data[(y * tc.width + x) * 4 + 3] ?? 0;
              if (a > 10) {
                hit = true;
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
              }
            }
          }
          if (!hit) return null;
          return {
            x: minX / tc.width,
            y: minY / tc.height,
            w: Math.max(1, maxX - minX) / tc.width,
            h: Math.max(1, maxY - minY) / tc.height,
          };
        } catch {
          return null; // CORS-tainted canvas or other read error
        }
      }

      const resolved: Resolved[] = [];
      for (const el of frontEls) {
        const bx = el.x ?? 0;
        const by = el.y ?? 0;
        const bw = el.width ?? 30;
        if (el.type === 'image' && el.content) {
          try {
            const img = document.createElement('img');
            img.crossOrigin = 'anonymous';
            await new Promise<void>((resolve, reject) => {
              img.onload = () => resolve();
              img.onerror = () => reject(new Error('img load failed'));
              img.src = el.content!;
            });
            const aspect = img.naturalHeight / img.naturalWidth;
            const fullW = bw;
            const fullH = bw * aspect;
            const trim = detectVisibleBbox(img);
            if (trim) {
              const visibleBx = bx + trim.x * fullW;
              const visibleBy = by + trim.y * fullH;
              const visibleBw = trim.w * fullW;
              const visibleBh = trim.h * fullH;
              resolved.push({ el, img, bx: visibleBx, by: visibleBy, bw: visibleBw, bh: visibleBh, srcRect: trim });
            } else {
              resolved.push({ el, img, bx, by, bw: fullW, bh: fullH });
            }
          } catch { /* skip element on load failure */ }
        } else if (el.type === 'text' && el.content) {
          // approximate height from fontSize (studio canvas was 800px, so
          // fontSize/800 * 100 ≈ height in percent space)
          const bh = ((el.fontSize ?? 24) / 800) * 100;
          resolved.push({ el, bx, by, bw, bh });
        }
      }

      if (resolved.length === 0) {
        if (!cancelled) setRenderedUrl(canvas.toDataURL('image/png'));
        return;
      }

      // Auto-fit: compute bounding box, then translate + scale so the
      // design fills ~90% of the tile regardless of where the customer
      // placed it on the original product canvas.
      const minX = Math.min(...resolved.map((r) => r.bx));
      const minY = Math.min(...resolved.map((r) => r.by));
      const maxX = Math.max(...resolved.map((r) => r.bx + r.bw));
      const maxY = Math.max(...resolved.map((r) => r.by + r.bh));
      const bboxW = Math.max(1, maxX - minX);
      const bboxH = Math.max(1, maxY - minY);
      const scale = (SIZE * 0.9) / Math.max(bboxW, bboxH); // % → px factor
      const offsetX = (SIZE - bboxW * scale) / 2 - minX * scale;
      const offsetY = (SIZE - bboxH * scale) / 2 - minY * scale;
      const px = (pct: number, off: number) => pct * scale + off;

      for (const r of resolved) {
        const { el } = r;
        const x = px(r.bx, offsetX);
        const y = px(r.by, offsetY);
        const w = r.bw * scale;
        if (el.type === 'image' && r.img) {
          if (r.srcRect) {
            const sx = r.srcRect.x * r.img.naturalWidth;
            const sy = r.srcRect.y * r.img.naturalHeight;
            const sw = r.srcRect.w * r.img.naturalWidth;
            const sh = r.srcRect.h * r.img.naturalHeight;
            ctx.drawImage(r.img, sx, sy, sw, sh, x, y, w, r.bh * scale);
          } else {
            ctx.drawImage(r.img, x, y, w, r.bh * scale);
          }
        } else if (el.type === 'text' && el.content) {
          const fontSize = r.bh * scale; // text height in px
          ctx.save();
          if (el.rotation) {
            ctx.translate(x + w / 2, y + fontSize / 2);
            ctx.rotate(((el.rotation || 0) * Math.PI) / 180);
            ctx.translate(-(x + w / 2), -(y + fontSize / 2));
          }
          ctx.font = `bold ${fontSize}px ${el.fontFamily ?? 'Inter'}`;
          ctx.fillStyle = el.color ?? '#000000';
          ctx.textAlign = (el.textAlign as CanvasTextAlign) ?? 'center';
          ctx.fillText(el.content, el.textAlign === 'left' ? x : x + w / 2, y + fontSize);
          ctx.restore();
        }
      }
      if (!cancelled) setRenderedUrl(canvas.toDataURL('image/png'));
    };
    run();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elementsKey, directUrl]);

  if (showComposite) {
    return <DesignProductComposite design={design} alt={alt} />;
  }
  const src = directUrl || renderedUrl;
  if (!src) {
    return (
      <div className="w-full h-full flex items-center justify-center">
        <Palette className="w-10 h-10 text-gray-300" />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      className="w-full h-full object-contain"
      onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
    />
  );
}



/**
 * One gang sheet (DTF) order on the dashboard's combined list.
 *
 * Deliberately NOT clickable into the quote detail modal — there is no quote
 * behind it. Actions link out to the DTF orders page, which is where the
 * status transitions and the print file actually live.
 */
/**
 * Every image a customer attached to a quote, first one first.
 *
 * design_url is only the FIRST upload — source_upload_urls and
 * extra_design_urls carry the rest, and anything reading design_url alone
 * silently drops them. Deduped because the first file usually appears in both
 * design_url and source_upload_urls.
 */
// Stage gate for the quotes Actions menu (Doc, 2026-09-28): before money
// moves the menu offers selling actions (Send Price, gang-sheet pricing,
// Reject, Delete); once the deposit is paid it offers production actions
// (Order blanks, Complete) and the destructive items go away.
function quotePaidStage(q: Quote): boolean {
  return Number((q as any).deposit_amount || 0) > 0
    || [...POST_DEPOSIT_STATUSES, 'completed'].includes(String(q.status));
}

function quoteArtwork(q: Quote): string[] {
  const urls = [
    ...(q.source_upload_urls ?? []),
    ...(q.design_url ? [q.design_url] : []),
    ...(q.extra_design_urls ?? []),
  ].filter((u): u is string => typeof u === 'string' && u.length > 0);
  return [...new Set(urls)];
}

/**
 * Every file a customer attached, one row each.
 *
 * Before this, the admin could reach exactly one: sendQuoteToArtLibrary and
 * downloadQuoteGraphic both read `design_url || mockup_image_url`, so a quote
 * with four uploads offered the first and silently dropped three. This lists
 * all of them — preview, open, download, and add to the Art Library either
 * one at a time or all at once.
 */
function QuoteFilesModal({ quote, onClose }: { quote: Quote; onClose: () => void }) {
  const urls = quoteArtwork(quote);
  const [busy, setBusy] = useState<string | null>(null);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [addingAll, setAddingAll] = useState(false);
  const who = quote.customer_name || quote.customerName || 'customer';

  async function addOne(url: string, index: number): Promise<boolean> {
    const res = await fetch('/api/admin/designs-library', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}`,
      },
      body: JSON.stringify({
        // Numbered so several files off one quote stay tellable apart in the
        // library; a row of identical "Quote #58" entries is useless.
        name: urls.length > 1 ? `Quote #${quote.id} — ${who} (${index + 1}/${urls.length})` : `Quote #${quote.id} — ${who}`,
        image_url: url,
        thumbnail_url: url,
        category: 'general',
        tags: ['from-quote', `quote-${quote.id}`],
      }),
    });
    return res.ok;
  }

  async function handleAddOne(url: string, index: number) {
    setBusy(url);
    try {
      if (await addOne(url, index)) {
        setAdded((prev) => new Set(prev).add(url));
        toast.success('Added to Art Library');
      } else {
        toast.error('Could not add that file');
      }
    } catch {
      toast.error('Network error adding to Art Library');
    } finally {
      setBusy(null);
    }
  }

  async function handleAddAll() {
    setAddingAll(true);
    // Sequential on purpose: firing a dozen POSTs at once got the library
    // endpoint rate-limited, and a partial failure is hard to explain.
    let ok = 0;
    for (const [i, url] of urls.entries()) {
      if (added.has(url)) continue;
      try {
        if (await addOne(url, i)) {
          ok += 1;
          setAdded((prev) => new Set(prev).add(url));
        }
      } catch { /* counted as a failure below */ }
    }
    setAddingAll(false);
    if (ok > 0) toast.success(`Added ${ok} file${ok === 1 ? '' : 's'} to the Art Library`);
    else toast.error('Nothing was added');
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-white rounded-xl max-w-2xl w-full max-h-[85vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 sticky top-0 bg-white">
          <div>
            <h3 className="font-semibold text-gray-900">Customer files</h3>
            <p className="text-xs text-gray-500">
              Quote #{quote.id} — {who} · {urls.length} file{urls.length === 1 ? '' : 's'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {urls.length > 1 && (
              <button
                onClick={handleAddAll}
                disabled={addingAll || urls.every((u) => added.has(u))}
                className="text-xs font-medium text-orange-700 bg-orange-50 px-3 py-1.5 rounded-lg flex items-center gap-1 disabled:opacity-50"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                {addingAll ? 'Adding…' : 'Add all to Library'}
              </button>
            )}
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600 p-1">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {urls.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-gray-400">
            No files were attached to this quote.
          </p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {urls.map((url, i) => (
              <li key={`${url}-${i}`} className="flex items-center gap-3 px-5 py-3">
                <a href={url} target="_blank" rel="noreferrer" className="shrink-0">
                  {/\.pdf(\?|$)/i.test(url) ? (
                    <div className="w-16 h-16 rounded border border-gray-200 bg-gray-50 flex items-center justify-center text-xs font-bold text-gray-500">
                      PDF
                    </div>
                  ) : (
                    <img
                      src={url}
                      alt={`File ${i + 1}`}
                      loading="lazy"
                      className="w-16 h-16 rounded object-contain border border-gray-200"
                      style={CHECKER_BG}
                    />
                  )}
                </a>
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-gray-900">File {i + 1} of {urls.length}</div>
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs text-blue-600 hover:underline break-all line-clamp-1"
                  >
                    {url.split('/').pop()}
                  </a>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <a
                    href={url}
                    download
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-medium text-gray-700 bg-gray-100 px-3 py-1.5 rounded-lg"
                  >
                    Download
                  </a>
                  <button
                    onClick={() => handleAddOne(url, i)}
                    disabled={busy === url || added.has(url)}
                    className="text-xs font-medium text-orange-700 bg-orange-50 px-3 py-1.5 rounded-lg disabled:opacity-50"
                  >
                    {added.has(url) ? 'In Library' : busy === url ? 'Adding…' : 'Add to Library'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * What has actually been collected on a quote.
 *
 * deposit_amount is set by the deposit webhook; balance_paid_at is set when
 * the remainder clears (or immediately, when they pay in full up front). The
 * grid showed neither, so an accepted quote and a fully paid one looked the
 * same.
 */
/** Mockup-card preview scroller: pages through every rendered side (front,
 *  back, …) with arrows + dots. Single image renders exactly as before. */
// Inline collection picker shown next to "✓ Added to TSB Direct" on the
// Mockups grid — reassigns the published product's storefront collection
// (campaign_ref) in place, including into a brand-new collection.
function StoreProductCollectionPicker({ storeId, product, collections, onSaved }: {
  storeId: number;
  product: { product_id: number; campaign_ref: string | null };
  collections: Array<{ key: string; count: number }>;
  onSaved: () => void;
}) {
  const [newMode, setNewMode] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);

  const save = async (key: string | null) => {
    setBusy(true);
    setFailed(false);
    try {
      await updateGroupStoreProduct(storeId, product.product_id, { campaign_ref: key });
      setNewMode(false);
      setNewKey('');
      onSaved();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  if (newMode) {
    return (
      <span className="inline-flex items-center gap-1">
        <input
          autoFocus
          value={newKey}
          onChange={(e) => setNewKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); if (slugify(newKey)) void save(slugify(newKey)); }
            if (e.key === 'Escape') { setNewMode(false); setNewKey(''); }
          }}
          placeholder="new collection"
          className="text-[11px] px-1.5 py-1 border border-gray-300 rounded w-28"
        />
        <button
          disabled={busy || !slugify(newKey)}
          onClick={() => void save(slugify(newKey))}
          className="text-[11px] px-1.5 py-1 rounded bg-gray-900 text-white disabled:opacity-40"
        >
          {busy ? '…' : 'Set'}
        </button>
        <button onClick={() => { setNewMode(false); setNewKey(''); }} className="text-[11px] text-gray-400 hover:text-gray-700">✕</button>
      </span>
    );
  }

  return (
    <select
      value={product.campaign_ref ?? ''}
      disabled={busy}
      onChange={(e) => {
        if (e.target.value === '__new__') { setNewMode(true); return; }
        void save(e.target.value || null);
      }}
      className={`text-[11px] px-1.5 py-1 rounded border bg-white text-gray-700 max-w-[150px] ${failed ? 'border-red-400' : 'border-gray-300'}`}
      title={failed ? 'Saving the collection failed — try again' : 'Storefront collection for this product'}
    >
      <option value="">no collection</option>
      {collections.map((c) => (
        <option key={c.key} value={c.key}>{c.key} ({c.count})</option>
      ))}
      {product.campaign_ref && !collections.some((c) => c.key === product.campaign_ref) && (
        <option value={product.campaign_ref}>{product.campaign_ref}</option>
      )}
      <option value="__new__">+ new collection…</option>
    </select>
  );
}

// "Add to TSB Direct" dialog — publishes a mockup as a store product via
// POST /api/admin/group-stores/:id/products/from-mockup. The server pulls
// the blank (ss_id), cost, colors/sizes, and previews off the mockup; the
// admin only sets title/slug/price and options here.
function AddToStoreModal({ mockup, collections, onClose, onDone }: {
  mockup: Mockup;
  collections: Array<{ key: string; count: number }>;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
  const [title, setTitle] = useState(mockup.name || '');
  const [slug, setSlug] = useState(slugify(mockup.name || ''));
  const [slugTouched, setSlugTouched] = useState(false);
  const [price, setPrice] = useState('');
  const [minQty, setMinQty] = useState('1');
  const [decoCost, setDecoCost] = useState('');
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    const cents = Math.round((parseFloat(price) || 0) * 100);
    if (!title.trim() || !slug.trim()) { setError('Title and URL slug are required.'); return; }
    if (cents <= 0) { setError('Enter a retail price.'); return; }
    setSaving(true);
    setError('');
    try {
      const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` };
      // Resolve the TSB Direct store id by slug — don't trust a hardcoded id.
      const listRes = await fetch('/api/admin/group-stores/list', { headers: auth });
      if (!listRes.ok) throw new Error('Could not load stores');
      const stores = await listRes.json();
      const direct = (Array.isArray(stores) ? stores : stores.stores || []).find(
        (s: { slug?: string }) => s.slug === 'tsb-direct',
      );
      if (!direct) throw new Error('TSB Direct store not found');
      const res = await fetch(`/api/admin/group-stores/${direct.id}/products/from-mockup`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          mockup_id: mockup.id,
          title: title.trim(),
          slug: slug.trim(),
          retail_price_cents: cents,
          min_qty: Math.max(1, parseInt(minQty, 10) || 1),
          decoration_cost_cents: decoCost.trim() ? Math.round((parseFloat(decoCost) || 0) * 100) : undefined,
          category: category.trim() || undefined,
          description: description.trim() || undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      onDone(`"${body.title}" is live on TSB Direct at /stores/tsb-direct`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Publish failed');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl max-w-md w-full max-h-[90vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-white border-b border-gray-200 px-5 py-4 flex items-center justify-between rounded-t-2xl">
          <div className="flex items-center gap-3 min-w-0">
            {(mockup.preview_image_url || mockup.product_image_url) && (
              <img src={mockup.preview_image_url || mockup.product_image_url || ''} alt="" className="w-10 h-10 rounded border border-gray-200 object-contain bg-gray-50" />
            )}
            <div className="min-w-0">
              <h3 className="font-display font-semibold text-gray-900">Add to TSB Direct</h3>
              <p className="text-xs text-gray-500 truncate">{mockup.name || `Mockup #${mockup.id}`} · {mockup.product_name || 'no product'}</p>
            </div>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 ml-3"><X className="w-5 h-5" /></button>
        </div>
        <form onSubmit={submit} className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Product title</label>
            <input
              value={title}
              onChange={(e) => { setTitle(e.target.value); if (!slugTouched) setSlug(slugify(e.target.value)); }}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              style={{ fontSize: '16px' }}
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">URL slug</label>
            <input
              value={slug}
              onChange={(e) => { setSlugTouched(true); setSlug(slugify(e.target.value)); }}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono"
              style={{ fontSize: '16px' }}
              required
            />
            <p className="text-[11px] text-gray-400 mt-0.5">tshirtbrothers.com/stores/tsb-direct/{slug || '…'}</p>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Retail price</label>
              <div className="relative">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-sm">$</span>
                <input type="number" step="0.01" min="0.01" value={price} onChange={(e) => setPrice(e.target.value)}
                  className="w-full pl-6 pr-2 py-2 border border-gray-300 rounded-lg text-sm" style={{ fontSize: '16px' }} required />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Min qty</label>
              <input type="number" min="1" value={minQty} onChange={(e) => setMinQty(e.target.value)}
                className="w-full px-2 py-2 border border-gray-300 rounded-lg text-sm" style={{ fontSize: '16px' }} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Deco cost</label>
              <div className="relative">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-sm">$</span>
                <input type="number" step="0.01" min="0" value={decoCost} onChange={(e) => setDecoCost(e.target.value)}
                  placeholder="opt." className="w-full pl-6 pr-2 py-2 border border-gray-300 rounded-lg text-sm" style={{ fontSize: '16px' }} />
              </div>
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Collection (optional)</label>
            <input
              list="tsb-direct-categories"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="Pick a collection or type a new one…"
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              style={{ fontSize: '16px' }}
            />
            <datalist id="tsb-direct-categories">
              {(collections.length > 0
                ? collections.map((c) => c.key)
                : ['T-Shirts', 'Long Sleeves', 'Hoodies & Sweatshirts', 'Hats', 'Youth', 'Holiday', 'Faith', 'Accessories']
              ).map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
            <p className="text-[11px] text-gray-400 mt-0.5">Groups the product into a storefront shelf on TSB Direct (e.g. the fall hero's collection).</p>
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Description (optional)</label>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" style={{ fontSize: '16px' }} />
          </div>
          <p className="text-[11px] text-gray-500">
            The blank, colors, sizes, wholesale cost, and preview images come from the mockup automatically.
          </p>
          {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg p-2.5">{error}</div>}
          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose} className="flex-1 px-4 py-2.5 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={saving}
              className="flex-1 flex items-center justify-center gap-2 bg-orange-600 hover:bg-orange-700 text-white px-4 py-2.5 rounded-lg text-sm font-semibold disabled:opacity-50">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              {saving ? 'Publishing…' : 'Publish to TSB Direct'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Click-to-rename title on a mockup card. Saves on Enter/blur via the
// mockups PATCH endpoint; Escape cancels.
// Mockup details editor. Everything the mockups table lets an admin set by
// hand — name, status, who it's for, and free-text notes — in one modal.
//
// This replaced a click-to-rename <input> that saved on blur. Blur fires for
// any reason the field loses focus (a background refetch re-rendering the
// grid, a stray click, switching apps), so a half-typed name could vanish
// with no save and no warning — what Kevin saw as "the mockup closes when I
// try to edit the name". An explicit Save/Cancel can't do that.
const MOCKUP_STATUSES: Mockup['status'][] = ['draft', 'sent', 'approved', 'rejected', 'converted_to_quote'];

// Settle on a value only after the user stops typing, so a lookup fires per
// pause instead of per keystroke.
function useDebouncedValue<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

function MockupDetailsModal({ mockup, onClose, onSaved }: {
  mockup: Mockup;
  onClose: () => void;
  onSaved: (patched: Partial<Mockup>) => void;
}) {
  const [form, setForm] = useState({
    name: mockup.name ?? '',
    status: mockup.status,
    customer_name: mockup.customer_name ?? '',
    customer_email: mockup.customer_email ?? '',
    notes: mockup.notes ?? '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  // Typing a customer name searches the customer book (name OR email) and
  // offers matches; picking one fills in the email and links customer_id, so
  // Send for Approval has a recipient without anyone retyping an address.
  // customerId is only overwritten by an explicit pick — hand-typing a name
  // leaves whatever link the mockup already had alone.
  const [customerId, setCustomerId] = useState<number | null>(mockup.customer_id);
  const [customerPicker, setCustomerPicker] = useState<'name' | 'email' | null>(null);
  const customerTerm = (customerPicker === 'email' ? form.customer_email : form.customer_name).trim();
  const debouncedTerm = useDebouncedValue(customerTerm, 250);
  const customerMatches = useQuery({
    queryKey: ['admin', 'customers', 'mockup-picker', debouncedTerm],
    queryFn: () => fetchCustomers(debouncedTerm),
    enabled: customerPicker !== null && debouncedTerm.length >= 2,
    staleTime: 60_000,
  });
  const suggestions = (customerMatches.data ?? []).slice(0, 8);

  // GET /admin/customers returns account rows (integer id) alongside guest
  // rows — people invoiced or quoted without an account — whose id is a
  // synthetic 'guest:<email>'. There's no users row for a guest to point
  // mockups.customer_id at, so only accounts create a link. Either way the
  // name and email fill in, which is all Send for Approval needs.
  const isAccount = (c: Customer) => /^\d+$/.test(String(c.id));

  function pickCustomer(c: Customer) {
    setForm((f) => ({ ...f, customer_name: c.name || f.customer_name, customer_email: c.email || f.customer_email }));
    setCustomerId(isAccount(c) ? Number(c.id) : null);
    setCustomerPicker(null);
  }

  // Escape closes the dialog — but only once the customer suggestion list is
  // down, so the first Escape dismisses the dropdown rather than throwing away
  // the whole edit.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (customerPicker) { setCustomerPicker(null); return; }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [customerPicker, onClose]);

  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    const patch = {
      name: form.name.trim() || null,
      status: form.status,
      customer_name: form.customer_name.trim() || null,
      customer_email: form.customer_email.trim() || null,
      customer_id: customerId,
      notes: form.notes.trim() || null,
    };
    try {
      const r = await fetch(`/api/admin/mockups/${mockup.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
        body: JSON.stringify(patch),
      });
      if (!r.ok) throw new Error(`Save failed (HTTP ${r.status})`);
      onSaved(patch as Partial<Mockup>);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" {...dismissOnBackdrop(onClose)}>
      <div className="bg-white rounded-xl w-full max-w-md shadow-xl">
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-200">
          <h3 className="font-semibold text-gray-900">Mockup details</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 space-y-3">
          <label className="block">
            <span className="text-xs font-medium text-gray-600">Name</span>
            <input
              autoFocus
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void save(); }}
              placeholder="Untitled"
              className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-orange-500"
              style={{ fontSize: '16px' }}
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-gray-600">Status</span>
            <select
              value={form.status}
              onChange={(e) => set('status', e.target.value)}
              className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:border-orange-500"
            >
              {MOCKUP_STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            {(['name', 'email'] as const).map((field) => (
              <div key={field} className="relative">
                <span className="text-xs font-medium text-gray-600">
                  {field === 'name' ? 'Customer name' : 'Customer email'}
                </span>
                <input
                  type={field === 'email' ? 'email' : 'text'}
                  autoComplete="off"
                  value={field === 'name' ? form.customer_name : form.customer_email}
                  onChange={(e) => {
                    set(field === 'name' ? 'customer_name' : 'customer_email', e.target.value);
                    setCustomerPicker(field);
                  }}
                  onFocus={() => setCustomerPicker(field)}
                  // Close on blur, but a frame later — a mousedown on a
                  // suggestion blurs the input before the click lands, and
                  // unmounting the list first would swallow the pick.
                  onBlur={() => setTimeout(() => setCustomerPicker((p) => (p === field ? null : p)), 150)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') { e.stopPropagation(); setCustomerPicker(null); }
                    if (e.key === 'Enter' && customerPicker === field && suggestions.length === 1) {
                      e.preventDefault();
                      pickCustomer(suggestions[0]!);
                    }
                  }}
                  placeholder={field === 'name' ? 'Start typing to search customers…' : 'name@example.com'}
                  className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-orange-500"
                  style={{ fontSize: '16px' }}
                />
                {customerPicker === field && debouncedTerm.length >= 2 && (
                  <div className="absolute z-10 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg max-h-56 overflow-y-auto">
                    {customerMatches.isError ? (
                      // A failed request is not "no matches" — surfacing it
                      // as such hid a 500 on /admin/customers for weeks.
                      <p className="px-3 py-2 text-xs text-red-500">
                        Customer search failed — what you typed is kept as-is.
                      </p>
                    ) : customerMatches.isFetching && suggestions.length === 0 ? (
                      <p className="px-3 py-2 text-xs text-gray-400">Searching…</p>
                    ) : suggestions.length === 0 ? (
                      <p className="px-3 py-2 text-xs text-gray-400">
                        No customer matches “{debouncedTerm}” — what you typed is kept as-is.
                      </p>
                    ) : (
                      suggestions.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => pickCustomer(c)}
                          className="w-full text-left px-3 py-2 hover:bg-orange-50 border-b border-gray-50 last:border-0"
                        >
                          <span className="block text-sm text-gray-900 truncate">
                            {c.name || '(no name)'}
                            {!isAccount(c) && <span className="ml-1.5 text-[10px] uppercase font-bold text-gray-400">guest</span>}
                          </span>
                          <span className="block text-[11px] text-gray-500 truncate">{c.email}</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
          {customerId != null ? (
            <p className="text-[11px] text-emerald-700">
              Linked to customer account #{customerId}.{' '}
              <button type="button" onClick={() => setCustomerId(null)} className="underline hover:text-emerald-900">Unlink</button>
            </p>
          ) : form.customer_email.trim() && (
            <p className="text-[11px] text-gray-400">Not linked to a customer account — the email above is still who gets the approval.</p>
          )}
          <label className="block">
            <span className="text-xs font-medium text-gray-600">Notes</span>
            <textarea
              value={form.notes}
              onChange={(e) => set('notes', e.target.value)}
              rows={4}
              placeholder="Ink colors, print sizes, who approved it, anything you need to remember…"
              className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm resize-y focus:outline-none focus:border-orange-500"
              style={{ fontSize: '16px' }}
            />
          </label>
          <p className="text-[11px] text-gray-400">
            The customer email is who <span className="font-medium">Send for Approval</span> goes to.
            Product and artwork are edited in Design Studio — use the Edit button on the card.
          </p>
          {error && <p className="text-xs text-red-600">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 px-5 py-3 border-t border-gray-200">
          <button onClick={onClose} className="px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900">Cancel</button>
          <button
            onClick={() => void save()}
            disabled={saving}
            className="px-4 py-1.5 bg-orange-500 text-white text-sm font-semibold rounded-lg hover:bg-orange-600 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

function MockupSideScroller({ images, alt }: { images: Array<{ src: string; label: string }>; alt: string }) {
  const [idx, setIdx] = useState(0);
  const cur = images[Math.min(idx, images.length - 1)]!;
  return (
    <div className="relative w-full h-full group">
      <img src={cur.src} alt={`${alt} — ${cur.label}`} loading="lazy" decoding="async" className="absolute inset-0 w-full h-full object-contain" />
      {images.length > 1 && (
        <>
          <button
            onClick={(e) => { e.stopPropagation(); setIdx((idx - 1 + images.length) % images.length); }}
            className="absolute left-1 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-white/90 border border-gray-200 shadow text-gray-600 hover:text-gray-900 items-center justify-center hidden group-hover:flex"
            aria-label="Previous side"
          >
            ‹
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); setIdx((idx + 1) % images.length); }}
            className="absolute right-1 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-white/90 border border-gray-200 shadow text-gray-600 hover:text-gray-900 items-center justify-center hidden group-hover:flex"
            aria-label="Next side"
          >
            ›
          </button>
          <span className="absolute top-2 right-2 text-[10px] font-semibold bg-black/50 text-white px-1.5 py-0.5 rounded">{cur.label}</span>
          <div className="absolute bottom-2 inset-x-0 flex justify-center gap-1.5">
            {images.map((im, i) => (
              <button
                key={i}
                onClick={(e) => { e.stopPropagation(); setIdx(i); }}
                aria-label={im.label}
                className={`w-2 h-2 rounded-full ${i === idx ? 'bg-orange-500' : 'bg-gray-300 hover:bg-gray-400'}`}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Should this invoice offer Send / Text / Record-payment?
 *
 * The server decides (lib/orderMoney.js) and ships `may_owe_money`; this
 * only mirrors the rule for payloads that predate the field. Note the bias
 * is the opposite of the one used for automated billing: there, ANY signal
 * saying "settled" suppresses an email, so nobody who has paid is chased.
 * Here, ANY signal saying money is owed shows the buttons, so a person can
 * look at the invoice and decide. Trusting `status` alone hid every control
 * on the 11 invoices marked paid that still show a balance.
 */
// <input type="date"> only accepts yyyy-MM-dd; the API hands back a full
// timestamp, which the field rejected and rendered blank.
function dateInputValue(v: string | null | undefined): string {
  if (!v) return '';
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v));
  return m?.[1] ?? '';
}

function mayOweMoney(inv: Invoice & { may_owe_money?: boolean }): boolean {
  if (typeof inv.may_owe_money === 'boolean') return inv.may_owe_money;
  if (inv.status === 'cancelled' || inv.status === 'draft') return false;
  if (inv.amount_due != null) return Number(inv.amount_due) > 0;
  return Number(inv.total) > 0 && Number(inv.amount_paid) < Number(inv.total);
}

// Can money be recorded against this invoice? Broader than mayOweMoney: a
// DRAFT is not yet a bill the customer owes, but a customer who pays cash
// at the counter before the bill was ever sent still needs that payment
// recorded — hiding the button on drafts was why "I couldn't close out an
// invoice" happened.
function canTakePayment(inv: Invoice & { may_owe_money?: boolean }): boolean {
  if (inv.status === 'cancelled') return false;
  if (inv.status === 'draft') return Number(inv.total) > 0 && Number(inv.amount_paid || 0) < Number(inv.total);
  return mayOweMoney(inv);
}

function paidState(q: Quote): { label: string; className: string } {
  // The resolved money block is authoritative: it reads the invoice wherever
  // one exists, which is where the money for an invoice-billed job actually
  // lands. Judging by the quote alone labelled fully-paid orders "Deposit
  // paid" for every job billed before the write-back existed.
  const money = q.money;
  if (money && money.total > 0) {
    if (money.paidInFull) return { label: 'Paid in full', className: 'text-green-700' };
    if (money.collected > 0) return { label: 'Deposit paid', className: 'text-amber-700' };
    // Money has moved nowhere, but the job has. Shout about it.
    if (['accepted', 'awaiting_approval', 'approved', 'in_production', 'ready', 'completed'].includes(q.status || '')) {
      return { label: '⚠ No payment on file', className: 'text-red-600 font-semibold' };
    }
    return { label: 'Unpaid', className: 'text-gray-400' };
  }

  // ── Fallback for payloads without `money` (older cached responses).
  if (q.balance_paid_at) return { label: 'Paid in full', className: 'text-green-700' };
  // deposit_amount alone is NOT payment evidence — send-price stamps it with
  // the 50% ask on every quoted quote. Status isn't evidence either: admins
  // can advance a quote through production by hand. Money has actually
  // arrived only when the payment webhook set accepted_at.
  if ((q as any).accepted_at) return { label: 'Deposit paid', className: 'text-amber-700' };
  // Post-acceptance stage with no payment on record — the job is moving
  // but nobody has collected a dollar. Shout about it.
  if (['accepted', 'awaiting_approval', 'approved', 'in_production', 'ready', 'completed'].includes(q.status || '')) {
    return { label: '⚠ No payment on file', className: 'text-red-600 font-semibold' };
  }
  return { label: 'Unpaid', className: 'text-gray-400' };
}

// ── Due dates ────────────────────────────────────────────────────────
// A DATE column comes back from pg as a timestamp (local midnight on the
// server, serialized as UTC), so `new Date(value)` lands on the previous
// day for anyone west of the server. Read the calendar date off the front
// of the string instead and rebuild it in local time.
function parseDueDate(value?: string | null): Date | null {
  if (!value) return null;
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (ymd) return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** YYYY-MM-DD in local time — what an <input type="date"> wants. */
function toDateInputValue(value?: string | null): string {
  const d = parseDueDate(value);
  if (!d) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// How much runway is left, as a colour the shop reads at a glance:
//   red    = past due        orange = due today
//   amber  = 1-2 days out    yellow = 3-7 days out
//   green  = more than a week    gray = delivered, or no date set
export type DueMeta = {
  date: Date;
  days: number;
  label: string;      // "Oct 5"
  chip: string;       // "2 days" / "OVERDUE 3d"
  chipClass: string;
  textClass: string;
};

function dueMeta(value?: string | null, done = false): DueMeta | null {
  const date = parseDueDate(value);
  if (!date) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((date.getTime() - today.getTime()) / 86400000);
  const label = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  if (done) {
    return { date, days, label, chip: 'Done', chipClass: 'bg-gray-100 text-gray-500', textClass: 'text-gray-500' };
  }
  if (days < 0) {
    return { date, days, label, chip: `Overdue ${Math.abs(days)}d`, chipClass: 'bg-red-600 text-white', textClass: 'text-red-700 font-semibold' };
  }
  if (days === 0) {
    return { date, days, label, chip: 'Due today', chipClass: 'bg-orange-500 text-white', textClass: 'text-orange-700 font-semibold' };
  }
  if (days <= 2) {
    return { date, days, label, chip: `${days} day${days === 1 ? '' : 's'}`, chipClass: 'bg-amber-100 text-amber-800', textClass: 'text-amber-800 font-medium' };
  }
  if (days <= 7) {
    return { date, days, label, chip: `${days} days`, chipClass: 'bg-yellow-50 text-yellow-800 border border-yellow-200', textClass: 'text-gray-700' };
  }
  return { date, days, label, chip: `${days} days`, chipClass: 'bg-green-50 text-green-700', textClass: 'text-gray-600' };
}

// Gang sheets are sold by turnaround tier, so the tier IS the deadline —
// same arithmetic the ops dashboard uses (hot rush same day, rush next day,
// standard two days from payment).
const GANG_TIER_DAYS: Record<string, number> = { standard: 2, rush: 1, hot_rush: 0 };

function gangSheetDue(order: GangSheetOrder): string | null {
  if (!order.paid_at) return null;
  const d = new Date(order.paid_at);
  if (isNaN(d.getTime())) return null;
  d.setDate(d.getDate() + (GANG_TIER_DAYS[order.tier || 'standard'] ?? 2));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A job is off the clock once it is handed over — a completed order should
 *  not sit in the list glowing red forever. */
function quoteIsDone(status?: string | null): boolean {
  return status === 'completed' || status === 'rejected';
}

/** Read-only due date + colour chip, for rows whose date is owned
 *  elsewhere (invoice editor, DTF tier deadline). */
function DueBadge({ value, done, hint }: { value?: string | null; done?: boolean; hint?: string }) {
  const meta = dueMeta(value, done);
  if (!meta) return <span className="text-gray-300">—</span>;
  return (
    <div title={hint || `Due ${meta.date.toLocaleDateString()}`}>
      <div className={`text-[13px] ${meta.textClass}`}>{meta.label}</div>
      <span className={`inline-block mt-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${meta.chipClass}`}>
        {meta.chip}
      </span>
    </div>
  );
}

/** Editable due date for a quote row. The native picker is the control —
 *  the chip under it is the colour code. */
function DueDateCell({
  value,
  done,
  onChange,
  saving,
}: {
  value?: string | null;
  done?: boolean;
  onChange: (next: string | null) => void;
  saving?: boolean;
}) {
  const meta = dueMeta(value, done);
  const input = toDateInputValue(value);
  return (
    // min-w-0 on both: a native date input's intrinsic width is wider than
    // this column, and without it the control refuses to shrink and spills
    // over the customer name next door.
    <div className="w-full min-w-0">
      <input
        type="date"
        value={input}
        disabled={saving}
        onChange={(e) => onChange(e.target.value || null)}
        aria-label="Due date"
        className={`block w-full min-w-0 bg-transparent border rounded px-1 py-0.5 text-[11px] cursor-pointer focus:outline-none focus:ring-1 focus:ring-red-400 ${
          meta ? `border-gray-200 ${meta.textClass}` : 'border-dashed border-gray-300 text-gray-400'
        } ${saving ? 'opacity-50' : ''}`}
      />
      {meta ? (
        <span className={`inline-block mt-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${meta.chipClass}`}>
          {meta.chip}
        </span>
      ) : (
        <span className="inline-block mt-0.5 text-[10px] text-gray-400">No due date</span>
      )}
    </div>
  );
}

// ── Texts inbox ──────────────────────────────────────────────────────
// Every conversation in one place: threads down the left (newest activity
// first, unread replies badged), the selected conversation on the right.
// Threads are keyed by phone number, so a customer with three jobs is one
// conversation — the quote link just points at the job their last message
// was attributed to.
function TextsAdmin({ onOpenQuote }: { onOpenQuote: (quoteId: number) => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [newPhone, setNewPhone] = useState('');
  // MMS attachments: uploaded to Spaces first (public URL), sent to Twilio
  // as mediaUrl. Images only — that's what carriers reliably deliver.
  const [attachments, setAttachments] = useState<{ url: string; content_type: string | null }[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();

  async function uploadAttachment(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast.error('Images only — carriers reject other MMS types'); return; }
    if (file.size > 5 * 1024 * 1024) { toast.error('Image too large for MMS (5MB max)'); return; }
    if (attachments.length >= 5) { toast.error('5 attachments max per text'); return; }
    setUploadingAttachment(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not read file'));
        reader.readAsDataURL(file);
      });
      const r = await fetch('/api/quotes/upload-design', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: dataUrl, filename: `sms-${Date.now()}-${file.name}` }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data?.error || 'Upload failed');
      setAttachments((prev) => [...prev, { url: data.url, content_type: file.type || null }]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploadingAttachment(false);
      if (attachInputRef.current) attachInputRef.current.value = '';
    }
  }

  const inboxQuery = useQuery({
    queryKey: ['admin', 'sms-inbox'],
    queryFn: fetchSmsInbox,
    refetchInterval: 30000,
  });
  const threads = inboxQuery.data || [];
  const activePhone = selected || threads[0]?.phone || null;

  const threadQuery = useQuery({
    queryKey: ['admin', 'sms-thread', activePhone],
    queryFn: () => fetchSmsThread(activePhone as string),
    enabled: Boolean(activePhone),
    refetchInterval: 20000,
  });
  const messages = threadQuery.data || [];
  const header = threads.find((t) => t.phone === activePhone);

  const sendMutation = useMutation({
    mutationFn: (body: string) => sendCustomerSms({
      phone: activePhone as string, body, quote_id: header?.quote_id ?? null, media: attachments,
    }),
    onSuccess: () => {
      setDraft('');
      setAttachments([]);
      queryClient.invalidateQueries({ queryKey: ['admin', 'sms-thread', activePhone] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'sms-inbox'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'sms-unread'] });
    },
  });

  // Reading a thread clears its unread badge server-side, so refresh the
  // counts once the messages land.
  useEffect(() => {
    if (threadQuery.data) {
      queryClient.invalidateQueries({ queryKey: ['admin', 'sms-unread'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'sms-inbox'] });
    }
    // Only when a different thread's messages arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadQuery.dataUpdatedAt]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-gray-900">Texts</h2>
          <p className="hidden text-xs text-gray-500 sm:block">
            Conversations with customers. Replies arrive here from the shop phone number.
          </p>
        </div>
        <form
          onSubmit={(e) => { e.preventDefault(); if (newPhone.trim()) { setSelected(newPhone.trim()); setNewPhone(''); } }}
          className="flex items-center gap-2"
        >
          <input
            value={newPhone}
            onChange={(e) => setNewPhone(e.target.value)}
            placeholder="Start a text: 404-555-1234"
            className="w-56 rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
          />
          <button type="submit" className="rounded-lg bg-gray-900 px-3 py-2 text-sm font-semibold text-white hover:bg-gray-800">
            Open
          </button>
        </form>
      </div>

      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        {/* Thread list */}
        <div className="max-h-[70vh] overflow-y-auto rounded-xl border border-gray-200 bg-white">
          {inboxQuery.isLoading ? (
            <div className="py-12 text-center text-gray-400"><Loader2 className="mx-auto h-6 w-6 animate-spin" /></div>
          ) : threads.length === 0 ? (
            <div className="px-4 py-12 text-center text-sm text-gray-400">
              No conversations yet. Text a customer from a quote, or start one above.
            </div>
          ) : (
            threads.map((t) => (
              <button
                key={t.phone}
                onClick={() => setSelected(t.phone)}
                className={`flex w-full items-start gap-2 border-b border-gray-100 px-4 py-3 text-left hover:bg-gray-50 ${
                  t.phone === activePhone ? 'bg-sky-50' : ''
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-gray-900">{t.customer_name || t.phone}</span>
                    {t.unread > 0 && (
                      <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white">{t.unread}</span>
                    )}
                  </div>
                  <div className="truncate text-xs text-gray-500">
                    {t.direction === 'out' ? 'You: ' : ''}{t.body}
                  </div>
                </div>
                <span className="shrink-0 text-[10px] text-gray-400">
                  {new Date(t.created_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                </span>
              </button>
            ))
          )}
        </div>

        {/* Conversation */}
        <div className="flex max-h-[70vh] flex-col rounded-xl border border-gray-200 bg-white">
          {!activePhone ? (
            <div className="grid flex-1 place-items-center px-4 py-16 text-sm text-gray-400">
              Pick a conversation
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 border-b border-gray-200 px-4 py-3">
                <div className="min-w-0">
                  <div className="truncate font-semibold text-gray-900">{header?.customer_name || activePhone}</div>
                  <div className="text-xs text-gray-500">{activePhone}</div>
                </div>
                {header?.quote_id && (
                  <button
                    onClick={() => onOpenQuote(header.quote_id as number)}
                    className="rounded-lg bg-gray-100 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-200"
                  >
                    Quote #{header.quote_id}
                  </button>
                )}
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto p-4">
                {threadQuery.isLoading ? (
                  <div className="py-12 text-center text-gray-400"><Loader2 className="mx-auto h-6 w-6 animate-spin" /></div>
                ) : messages.length === 0 ? (
                  <div className="py-12 text-center text-xs text-gray-400">No texts yet — send the first one.</div>
                ) : (
                  messages.map((m) => (
                    <div key={m.id} className={`flex ${m.direction === 'out' ? 'justify-end' : 'justify-start'}`}>
                      <div
                        className={`max-w-[75%] rounded-2xl px-3 py-2 text-sm ${
                          m.direction === 'out' ? 'rounded-br-sm bg-sky-600 text-white' : 'rounded-bl-sm bg-gray-100 text-gray-900'
                        }`}
                      >
                        {m.body && <div className="whitespace-pre-wrap break-words">{m.body}</div>}
                        {m.media?.map((att, i) => (
                          // Inbound Twilio media and our Spaces uploads are
                          // both images in practice; show the picture, fall
                          // back to a link for anything else (vcard, video…).
                          !att.content_type || att.content_type.startsWith('image/') ? (
                            <a key={i} href={att.url} target="_blank" rel="noreferrer" className="mt-1.5 block">
                              <img
                                src={att.url}
                                alt={`Attachment ${i + 1}`}
                                loading="lazy"
                                className="max-h-56 max-w-full rounded-lg border border-black/10 bg-white object-contain"
                              />
                            </a>
                          ) : (
                            <a key={i} href={att.url} target="_blank" rel="noreferrer" className="mt-1 block text-[10px] underline opacity-80">
                              attachment {i + 1} ({att.content_type})
                            </a>
                          )
                        ))}
                        <div className={`mt-0.5 text-[10px] ${m.direction === 'out' ? 'text-sky-100' : 'text-gray-400'}`}>
                          {new Date(m.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div className="border-t border-gray-200 p-3">
                {attachments.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-2">
                    {attachments.map((att, i) => (
                      <div key={att.url} className="relative">
                        <img src={att.url} alt={`Attachment ${i + 1}`} className="h-16 w-16 rounded-lg border border-gray-200 object-cover" />
                        <button
                          type="button"
                          aria-label={`Remove attachment ${i + 1}`}
                          onClick={() => setAttachments((prev) => prev.filter((a) => a.url !== att.url))}
                          className="absolute -right-1.5 -top-1.5 rounded-full bg-gray-900 p-0.5 text-white shadow hover:bg-red-600"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  rows={2}
                  maxLength={1200}
                  placeholder="Type a text…"
                  className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
                <div className="mt-2 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <input
                      ref={attachInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => uploadAttachment(e.target.files?.[0])}
                    />
                    <button
                      type="button"
                      onClick={() => attachInputRef.current?.click()}
                      disabled={uploadingAttachment || sendMutation.isPending}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                    >
                      {uploadingAttachment
                        ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                        : <ImageIcon className="h-3.5 w-3.5" aria-hidden />}
                      {uploadingAttachment ? 'Uploading…' : 'Add photo'}
                    </button>
                    <span className="text-[11px] text-gray-400">{draft.length}/1200</span>
                  </div>
                  <button
                    onClick={() => (draft.trim() || attachments.length) && sendMutation.mutate(draft.trim())}
                    disabled={(!draft.trim() && attachments.length === 0) || sendMutation.isPending || uploadingAttachment}
                    className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    {sendMutation.isPending ? 'Sending…' : 'Send Text'}
                  </button>
                </div>
                {sendMutation.isError && (
                  <div className="mt-1 text-xs text-red-600">{(sendMutation.error as Error).message}</div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Customer email ───────────────────────────────────────────────────
// "Email Customer" composes right in the quote drawer and sends through
// the shop mailbox (/api/mail/send — Purelymail, proper SPF/DKIM), so it
// lands in the Mail section's Sent folder. "Save draft" files the text
// under Mail → Drafts instead of sending.
function QuoteEmailPanel({ quoteId, email, prefill }: {
  quoteId: string | number;
  email: string;
  prefill: { body: string; key: number } | null;
}) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('info@tshirtbrothers.com');
  const [to, setTo] = useState(email);
  const [subject, setSubject] = useState(`Quote #${quoteId} — T-Shirt Brothers`);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState<'send' | 'draft' | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => { setTo(email); }, [email]);
  useEffect(() => {
    if (prefill) { setBody(prefill.body); setOpen(true); setNote(null); }
  }, [prefill?.key]);

  const post = async (path: string, kind: 'send' | 'draft') => {
    if (!to.trim()) { setNote('Add a recipient first'); return; }
    if (!body.trim()) { setNote('Write the message first'); return; }
    setBusy(kind);
    setNote(null);
    try {
      const r = await fetch(path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}`,
        },
        body: JSON.stringify({ from, to, subject, text: body }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || `Failed (${r.status})`);
      if (kind === 'send') { setNote('Sent ✓ — logged in Mail › Sent'); setBody(''); }
      else setNote('Draft saved ✓ — find it in Mail › Drafts');
    } catch (err) {
      setNote((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (!email) {
    return (
      <div className="w-full py-3 text-center text-sm text-gray-400 border border-dashed border-gray-200 rounded-lg">
        No email address on this quote — nothing to email
      </div>
    );
  }

  return (
    <div className="border border-gray-200 rounded-lg overflow-hidden">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full py-3 bg-indigo-600 text-white font-semibold hover:bg-indigo-700 flex items-center justify-center gap-2"
      >
        <Mail className="w-4 h-4" />
        {open ? 'Hide Email' : 'Email Customer'}
      </button>
      {open && (
        <div className="p-3 space-y-2 bg-gray-50">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="text-[11px] text-gray-500">From
              <input value={from} onChange={(e) => setFrom(e.target.value)}
                className="mt-0.5 w-full border border-gray-200 rounded px-2 py-1.5 text-sm" style={{ fontSize: '16px' }} />
            </label>
            <label className="text-[11px] text-gray-500">To
              <input value={to} onChange={(e) => setTo(e.target.value)}
                className="mt-0.5 w-full border border-gray-200 rounded px-2 py-1.5 text-sm" style={{ fontSize: '16px' }} />
            </label>
          </div>
          <label className="block text-[11px] text-gray-500">Subject
            <input value={subject} onChange={(e) => setSubject(e.target.value)}
              className="mt-0.5 w-full border border-gray-200 rounded px-2 py-1.5 text-sm" style={{ fontSize: '16px' }} />
          </label>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={6}
            placeholder="Write the email — or generate one with Draft Reply above and tap Use in email."
            className="w-full border border-gray-200 rounded px-2 py-1.5 text-sm"
            style={{ fontSize: '16px' }}
          />
          {note && <p className="text-xs text-gray-600">{note}</p>}
          <div className="flex gap-2">
            <button
              disabled={busy !== null}
              onClick={() => post('/api/mail/send', 'send')}
              className="flex-1 px-3 py-2 text-sm font-semibold bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50"
            >
              {busy === 'send' ? 'Sending…' : 'Send email'}
            </button>
            <button
              disabled={busy !== null}
              onClick={() => post('/api/mail/draft', 'draft')}
              className="px-3 py-2 text-sm font-semibold bg-white border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-100 disabled:opacity-50"
            >
              {busy === 'draft' ? 'Saving…' : 'Save draft'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Customer texting ─────────────────────────────────────────────────
// "Text Customer" opens the conversation with this phone number: every
// message we've sent plus every reply Twilio has posted to
// /api/sms/inbound. Replies are keyed by phone, so a customer with two
// quotes shows the same thread in both — which is how texting works.
function QuoteSmsPanel({ quoteId, phone, customerName }: { quoteId: string | number; phone: string; customerName: string }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const queryClient = useQueryClient();

  const threadQuery = useQuery({
    queryKey: ['admin', 'sms-thread', phone],
    queryFn: () => fetchSmsThread(phone),
    enabled: open && Boolean(phone),
    refetchInterval: open ? 20000 : false,
  });

  const sendMutation = useMutation({
    mutationFn: (body: string) => sendCustomerSms({ phone, body, quote_id: quoteId }),
    onSuccess: () => {
      setDraft('');
      queryClient.invalidateQueries({ queryKey: ['admin', 'sms-thread', phone] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'sms-inbox'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'sms-unread'] });
    },
  });

  if (!phone) {
    return (
      <div className="w-full py-3 text-center text-sm text-gray-400 border border-dashed border-gray-200 rounded-lg">
        No phone number on this quote — nothing to text
      </div>
    );
  }

  const messages = threadQuery.data || [];

  return (
    <div className="border border-gray-200 rounded-lg overflow-hidden">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full py-3 bg-sky-600 text-white font-semibold hover:bg-sky-700 flex items-center justify-center gap-2"
      >
        <MessageSquare className="w-4 h-4" />
        {open ? 'Hide Texts' : 'Text Customer'}
      </button>
      {open && (
        <div className="p-3 space-y-3 bg-gray-50">
          <div className="text-[11px] text-gray-500">
            Texting {customerName || 'customer'} at {phone}. Their replies land here.
          </div>
          <div className="max-h-64 overflow-y-auto space-y-2 bg-white rounded-lg border border-gray-200 p-2">
            {threadQuery.isLoading ? (
              <div className="py-6 text-center text-gray-400"><Loader2 className="w-5 h-5 animate-spin mx-auto" /></div>
            ) : messages.length === 0 ? (
              <div className="py-6 text-center text-xs text-gray-400">No texts yet</div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className={`flex ${m.direction === 'out' ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${
                      m.direction === 'out' ? 'bg-sky-600 text-white rounded-br-sm' : 'bg-gray-100 text-gray-900 rounded-bl-sm'
                    }`}
                  >
                    <div className="whitespace-pre-wrap break-words">{m.body}</div>
                    {/* MMS media sits behind Twilio's auth, so it is a link
                        rather than an inline preview. */}
                    {m.media?.map((att, i) => (
                      <a
                        key={i}
                        href={att.url}
                        target="_blank"
                        rel="noreferrer"
                        className="block text-[10px] underline mt-1 opacity-80"
                      >
                        attachment {i + 1}
                      </a>
                    ))}
                    <div className={`text-[10px] mt-0.5 ${m.direction === 'out' ? 'text-sky-100' : 'text-gray-400'}`}>
                      {new Date(m.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            maxLength={1200}
            placeholder={`Hi ${customerName ? customerName.split(' ')[0] : 'there'} — quick update on your order...`}
            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
          />
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-gray-400">{draft.length}/1200</span>
            <button
              onClick={() => draft.trim() && sendMutation.mutate(draft.trim())}
              disabled={!draft.trim() || sendMutation.isPending}
              className="px-4 py-2 bg-sky-600 text-white text-sm font-semibold rounded-lg hover:bg-sky-700 disabled:opacity-50"
            >
              {sendMutation.isPending ? 'Sending…' : 'Send Text'}
            </button>
          </div>
          {sendMutation.isError && (
            <div className="text-xs text-red-600">{(sendMutation.error as Error).message}</div>
          )}
        </div>
      )}
    </div>
  );
}

/** Small square preview with a count when there is more than one file. */
// Checkerboard backdrop for artwork previews — white or light designs on
// transparency are invisible on a plain white/gray tile (Cheryl's white
// hoodie text, 2026-09-28). Squares show through wherever the art is
// transparent, so light art still reads.
const CHECKER_BG: React.CSSProperties = {
  backgroundImage:
    'conic-gradient(#d1d5db 0 25%, #f9fafb 0 50%, #d1d5db 0 75%, #f9fafb 0)',
  backgroundSize: '12px 12px',
};

// The tile prefers the mockup (design ON the product — always visually
// recognizable, and quotes like Robert's #193 have ONLY a mockup) and
// falls back to the first uploaded file. The count badge still counts
// the customer's files, which is what the modal lists.
function ArtThumb({ urls, preview, alt }: { urls: string[]; preview?: string | null; alt: string }) {
  const src = preview || urls[0];
  if (!src) {
    return <div className="w-10 h-10 rounded bg-gray-100 border border-gray-200 shrink-0" aria-hidden />;
  }
  return (
    <div className="relative w-10 h-10 shrink-0">
      {/\.pdf(\?|$)/i.test(src) ? (
        <div className="w-10 h-10 rounded border border-gray-200 bg-gray-50 flex items-center justify-center text-[9px] font-bold text-gray-500">
          PDF
        </div>
      ) : (
      <img
        src={src}
        alt={alt}
        loading="lazy"
        className="w-10 h-10 rounded object-cover border border-gray-200"
        style={CHECKER_BG}
      />
      )}
      {urls.length > 1 && (
        <span
          className="absolute -bottom-1 -right-1 bg-gray-900 text-white text-[9px] leading-none px-1 py-0.5 rounded-full font-semibold"
          title={`${urls.length} files attached`}
        >
          {urls.length}
        </span>
      )}
    </div>
  );
}

// Gang sheet files are 300 DPI and the store treats 1 ft as 3,600 px, so the
// pixel dimensions are readable as inches — worth showing, because the sheet
// someone BUYS and the artwork they upload are often different sizes. India
// booker's is the case in point: a 2 ft sheet carrying 12 inches of art.
const DTF_DPI = 300;

function sheetDims(order: GangSheetOrder): string {
  if (!order.file_width_px || !order.file_height_px) return 'artwork size unknown';
  const w = (order.file_width_px / DTF_DPI).toFixed(1).replace(/\.0$/, '');
  const h = (order.file_height_px / DTF_DPI).toFixed(1).replace(/\.0$/, '');
  return `art ${w}" x ${h}"`;
}

function sheetTitle(order: GangSheetOrder): string {
  const parts = [
    order.length_ft ? `${order.length_ft} ft gang sheet` : 'Gang sheet',
    sheetDims(order),
    order.delivery === 'ship' ? 'ship' : 'pickup',
  ];
  return parts.join(' — ');
}

/** The same gang sheet order as a phone card, matching the quote cards it
 *  sits between. */
// A storefront sale riding in the pipeline list. Row click opens the store
// order's own detail page, which is where it gets packed, labelled and
// advanced — this row exists so the order is *found*, not re-managed here.
function StoreOrderRow({ order }: { order: AdminStoreOrder }) {
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const cover = (order.lines ?? []).find((l) => l.cover_image)?.cover_image || null;
  const title = storeOrderTitle(order);
  const qty = storeOrderQty(order);
  const open = () => navigate(`/admin/store-order/${order.id}`);
  return (
    <tr onClick={open} className="hover:bg-gray-50 cursor-pointer">
      <td className="px-3 py-2">
        {cover ? (
          <img
            src={cover}
            alt={`${title} — ${order.store_name}`}
            className="w-10 h-10 rounded border border-gray-200 shrink-0 object-cover"
          />
        ) : (
          <div className="w-10 h-10 rounded bg-emerald-50 border border-emerald-200 shrink-0 grid place-items-center text-[9px] text-emerald-600 font-semibold">STORE</div>
        )}
      </td>
      <td className="px-3 py-2 text-gray-600 whitespace-nowrap">
        {new Date(order.created_at).toLocaleDateString()}
      </td>
      <td className="px-3 py-2 whitespace-nowrap font-mono text-xs text-gray-500" title="Store order id">SO-{order.id}</td>
      <td className="px-3 py-2 whitespace-nowrap">
        <DueBadge
          value={storeOrderDue(order)}
          done={storeOrderIsDone(order.status)}
          hint={`${STORE_ORDER_TURNAROUND_DAYS}-day turnaround from the sale — a storefront order carries no customer deadline`}
        />
      </td>
      <td className="px-3 py-2 text-gray-900">
        <div className="truncate" title={order.buyer_name ?? ''}>{order.buyer_name || order.buyer_email || '—'}</div>
        {order.buyer_phone && (
          <a href={`tel:${order.buyer_phone}`} onClick={(e) => e.stopPropagation()} className="text-[11px] text-gray-500 hover:text-red-600">
            {order.buyer_phone}
          </a>
        )}
      </td>
      <td className="px-3 py-2 text-gray-600">
        <div className="truncate" title={order.buyer_email ?? ''}>{order.buyer_email || '—'}</div>
      </td>
      {/* Which store sold it is the first thing to know about one of these —
          it decides whose split and whose branding the order belongs to — so
          the store name is the badge and the product titles ride under it. */}
      <td className="px-3 py-2 text-gray-600">
        <div className="min-w-0" title={`${order.store_name} — ${title}`}>
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="inline-block px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-semibold uppercase tracking-wide shrink-0">Store</span>
            <span className="font-medium text-gray-900 truncate">{order.store_name}</span>
          </div>
          <div className="text-[11px] text-gray-500 truncate">
            {title}
            <span className="ml-1 uppercase">{order.fulfillment_type === 'pickup' ? '· pickup' : '· ship'}</span>
          </div>
        </div>
      </td>
      <td className="px-3 py-2 text-gray-600 text-right whitespace-nowrap">{qty || '—'}</td>
      <td className="px-3 py-2 text-right whitespace-nowrap">
        <div className="text-gray-900">${(Number(order.gross_total_cents || 0) / 100).toFixed(2)}</div>
        {/* A storefront order only exists because Stripe took the money, so
            it is paid by construction — unless it was reversed. */}
        <div className={`text-[11px] ${order.status === 'refunded' ? 'text-amber-700' : 'text-green-700'}`}>
          {order.status === 'refunded' ? 'Refunded' : 'Paid in full'}
        </div>
      </td>
      <td className="px-3 py-2 whitespace-nowrap"><StatusBadge status={order.status} /></td>
      <td className="px-3 py-2 relative whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
        <button onClick={() => setMenuOpen((v) => !v)} className="inline-flex items-center gap-1 text-sm text-gray-700 hover:text-gray-900">
          Actions <ChevronDown className="w-3.5 h-3.5" />
        </button>
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
            <div className="absolute right-2 top-8 z-20 w-44 rounded-lg border border-gray-200 bg-white py-1 shadow-lg">
              <button
                onClick={() => { setMenuOpen(false); open(); }}
                className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 flex items-center gap-2 text-gray-700 font-medium"
              >
                <Eye className="w-3.5 h-3.5" /> Open order
              </button>
              {order.buyer_email && (
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    window.location.href = `/admin?section=mail&composeTo=${encodeURIComponent(order.buyer_email!)}&composeSubject=${encodeURIComponent(`Your ${order.store_name} order #${order.id}`)}`;
                  }}
                  className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 flex items-center gap-2 text-gray-700 font-medium"
                >
                  <Mail className="w-3.5 h-3.5" /> Email customer
                </button>
              )}
              <Link
                to="/admin/store-orders"
                onClick={() => setMenuOpen(false)}
                className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 flex items-center gap-2 text-gray-700 font-medium"
              >
                <ShoppingBag className="w-3.5 h-3.5" /> All store orders
              </Link>
            </div>
          </>
        )}
      </td>
    </tr>
  );
}

function StoreOrderCard({ order }: { order: AdminStoreOrder }) {
  const title = storeOrderTitle(order);
  const qty = storeOrderQty(order);
  return (
    <Link
      to={`/admin/store-order/${order.id}`}
      className="block bg-white rounded-xl border border-gray-200 p-4 space-y-3 active:bg-gray-50"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-medium text-gray-900 truncate">
            {order.buyer_name || order.buyer_email || '—'}
            <span className="ml-2 font-mono font-normal text-xs text-gray-500">SO-{order.id}</span>
          </div>
          <div className="text-xs text-gray-500 truncate">{order.buyer_email || '—'}</div>
        </div>
        <StatusBadge status={order.status} />
      </div>
      <div className="space-y-0.5">
        <div className="flex items-center gap-1.5 text-sm text-gray-900 min-w-0">
          <span className="inline-block px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-semibold uppercase tracking-wide shrink-0">Store</span>
          <span className="font-medium truncate">{order.store_name}</span>
        </div>
        <div className="text-[11px] text-gray-500 truncate">
          {title}{qty ? ` · ${qty} item${qty === 1 ? '' : 's'}` : ''}
          {order.fulfillment_type === 'pickup' ? ' · pickup' : ' · ship'}
        </div>
      </div>
      <div className="flex items-center justify-between text-xs text-gray-500">
        <span>{new Date(order.created_at).toLocaleDateString()}</span>
        <span className={order.status === 'refunded' ? 'font-medium text-amber-700' : 'font-medium text-green-700'}>
          ${(Number(order.gross_total_cents || 0) / 100).toFixed(2)}{order.status === 'refunded' ? ' refunded' : ' paid'}
        </span>
      </div>
    </Link>
  );
}

function GangSheetCard({ order }: { order: GangSheetOrder }) {
  const when = order.paid_at || order.created_at;
  const size = order.length_ft ? `${order.length_ft} ft gang sheet` : 'Gang sheet';
  const rush = order.tier === 'hot_rush' || order.tier === 'rush';
  return (
    <Link
      to="/admin/dtf-orders"
      className="block bg-white rounded-xl border border-gray-200 p-4 space-y-3 active:bg-gray-50"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-medium text-gray-900 truncate">{order.customer_name || '—'}</div>
          <div className="text-xs text-gray-500 truncate">{order.customer_email || '—'}</div>
        </div>
        <StatusBadge status={order.status} />
      </div>
      <div className="space-y-0.5">
        <div className="flex items-center gap-1.5 text-sm text-gray-900">
          <span className="inline-block px-1.5 py-0.5 rounded bg-red-50 text-red-700 text-[10px] font-semibold uppercase tracking-wide">DTF</span>
          <span className="font-medium">{size} gang sheet</span>
          {rush && <span className="text-orange-600 text-[10px] font-semibold uppercase">{order.tier === 'hot_rush' ? 'Hot rush' : 'Rush'}</span>}
        </div>
        <div className="text-[11px] text-gray-500">{sheetDims(order)}</div>
      </div>
      <div className="flex items-center justify-between text-xs text-gray-500">
        <span>{new Date(when).toLocaleDateString()}</span>
        {order.price_cents != null && (
          <span className={order.paid_at ? 'font-medium text-green-700' : 'font-medium text-gray-900'}>
            ${(order.price_cents / 100).toFixed(2)}{order.paid_at ? ' paid' : ''}
          </span>
        )}
      </div>
    </Link>
  );
}

// An in-progress invoice riding in the pipeline list. Row click opens it in
// the invoice editor (via onOpen); Actions mirrors the other row kinds.
function InvoicePipelineRow({ inv, onOpen, onArchived }: { inv: Invoice; onOpen: (inv: Invoice) => void; onArchived?: () => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const qty = (inv.items || []).reduce((s, it) => s + (Number(it.quantity) || 0), 0);
  const firstDesc = (inv.items || [])[0]?.description || '';
  return (
    <tr onClick={() => onOpen(inv)} className="hover:bg-gray-50 cursor-pointer">
      <td className="px-3 py-2">
        {inv.mockup_preview_url ? (
          <img src={inv.mockup_preview_url} alt="" className="w-10 h-10 rounded object-cover border border-gray-200 bg-white" />
        ) : (
          <div className="w-10 h-10 rounded bg-blue-50 border border-blue-200 shrink-0 grid place-items-center text-[9px] text-blue-500 font-semibold">INV</div>
        )}
      </td>
      <td className="px-3 py-2 text-gray-600 whitespace-nowrap">{new Date(inv.created_at).toLocaleDateString()}</td>
      <td className="px-3 py-2 whitespace-nowrap font-mono text-xs" onClick={(e) => e.stopPropagation()}>
        {inv.quote_id != null ? (
          <a href={`/admin/order/${inv.quote_id}`} className="text-gray-700 hover:text-red-600 hover:underline" title="Open the order">{orderNumber(inv.quote_id)}</a>
        ) : <span className="text-gray-300">—</span>}
      </td>
      {/* An invoice's due date is owned by the invoice editor, so it reads
          here and is edited there (row click opens it). */}
      <td className="px-3 py-2 whitespace-nowrap">
        <DueBadge value={inv.due_date} done={inv.status === 'paid' || inv.status === 'cancelled'} hint="Invoice due date — edit in the invoice" />
      </td>
      <td className="px-3 py-2 text-gray-900">
        <div className="max-w-[160px] truncate" title={inv.customer_name}>{inv.customer_name}</div>
        {inv.customer_phone && (
          <a href={`tel:${inv.customer_phone}`} onClick={(e) => e.stopPropagation()} className="text-[11px] text-gray-500 hover:text-red-600">
            {inv.customer_phone}
          </a>
        )}
      </td>
      <td className="px-3 py-2 text-gray-600"><div className="max-w-[200px] truncate" title={inv.customer_email}>{inv.customer_email}</div></td>
      <td className="px-3 py-2 text-gray-600">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="inline-block px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-semibold uppercase tracking-wide shrink-0">Invoice</span>
          <span className="font-medium text-gray-900 truncate">{inv.invoice_number}</span>
          {orderNumber(inv.quote_id) && <span className="text-xs text-gray-500 whitespace-nowrap">· {orderNumber(inv.quote_id)}</span>}
        </div>
        {firstDesc && <div className="text-[11px] text-gray-500 truncate">{firstDesc}</div>}
      </td>
      <td className="px-3 py-2 text-gray-600 text-right whitespace-nowrap">{qty || '—'}</td>
      <td className="px-3 py-2 text-right whitespace-nowrap">
        <div className="text-gray-900">${Number(inv.total).toFixed(2)}</div>
        <div className={`text-[11px] ${Number(inv.amount_paid) > 0 ? 'text-amber-700' : 'text-gray-400'}`}>
          {Number(inv.amount_due) <= 0 ? 'Paid in full' : Number(inv.amount_paid) > 0 ? `Due $${Number(inv.amount_due).toFixed(2)}` : 'Unpaid'}
        </div>
      </td>
      <td className="px-3 py-2 whitespace-nowrap"><StatusBadge status={inv.status} /></td>
      <td className="px-3 py-2 relative whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
        <button onClick={() => setMenuOpen((v) => !v)} className="inline-flex items-center gap-1 text-sm text-gray-700 hover:text-gray-900">
          Actions <ChevronDown className="w-3.5 h-3.5" />
        </button>
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
            <div className="absolute right-2 top-8 z-20 w-44 rounded-lg border border-gray-200 bg-white py-1 shadow-lg">
              <button
                onClick={() => { setMenuOpen(false); onOpen(inv); }}
                className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 flex items-center gap-2 text-gray-700 font-medium"
              >
                <Eye className="w-3.5 h-3.5" /> Open invoice
              </button>
              {/* The invoice is the bill; the order is the job. Production,
                  Start Production and Order Ready all live on the order
                  page, and from an invoice row the only route there was a
                  small order-number link in another column — which is how
                  an order ends up looking like it cannot be marked ready. */}
              {inv.quote_id != null && (
                <a
                  href={`/admin/order/${inv.quote_id}`}
                  onClick={() => setMenuOpen(false)}
                  className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 flex items-center gap-2 text-gray-700 font-medium"
                >
                  <ClipboardList className="w-3.5 h-3.5" /> Open order {orderNumber(inv.quote_id)}
                </a>
              )}
              <button
                onClick={() => {
                  setMenuOpen(false);
                  window.location.href = `/admin?section=mail&composeTo=${encodeURIComponent(inv.customer_email)}&composeSubject=${encodeURIComponent(`Invoice ${inv.invoice_number}`)}`;
                }}
                className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 flex items-center gap-2 text-gray-700 font-medium"
              >
                <Mail className="w-3.5 h-3.5" /> Email customer
              </button>
              <button
                onClick={() => {
                  setMenuOpen(false);
                  window.location.href = `/admin?section=purchasing&invoice=${inv.id}`;
                }}
                className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 flex items-center gap-2 text-gray-700 font-medium"
              >
                <Package className="w-3.5 h-3.5" /> Order blanks (S&amp;S)
              </button>
              <button
                onClick={async () => {
                  setMenuOpen(false);
                  const res = await fetch(`/api/invoices/${inv.id}/archive`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('tsb_token')}` },
                  });
                  if (res.ok) onArchived?.();
                }}
                className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 flex items-center gap-2 text-amber-700 font-medium"
              >
                <FolderOpen className="w-3.5 h-3.5" /> Archive
              </button>
            </div>
          </>
        )}
      </td>
    </tr>
  );
}

function InvoicePipelineCard({ inv, onOpen }: { inv: Invoice; onOpen: (inv: Invoice) => void }) {
  return (
    <div onClick={() => onOpen(inv)} className="block bg-white rounded-xl border border-gray-200 p-4 space-y-2 active:bg-gray-50 cursor-pointer">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-medium text-gray-900 truncate">{inv.customer_name}</div>
          <div className="text-xs text-gray-500 truncate">{inv.customer_email}</div>
        </div>
        <StatusBadge status={inv.status} />
      </div>
      <div className="text-sm text-gray-700 flex items-center gap-1.5">
        <span className="inline-block px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-semibold uppercase">Invoice</span>
        {inv.invoice_number}
        {orderNumber(inv.quote_id) && <span className="text-xs text-gray-500">· {orderNumber(inv.quote_id)}</span>}
      </div>
      <div className="text-sm">
        <span className="font-semibold text-gray-900">${Number(inv.total).toFixed(2)}</span>
        <span className={`ml-2 text-xs ${Number(inv.amount_paid) > 0 ? 'text-amber-700' : 'text-gray-400'}`}>
          {Number(inv.amount_due) <= 0 ? 'Paid in full' : Number(inv.amount_paid) > 0 ? `Due $${Number(inv.amount_due).toFixed(2)}` : 'Unpaid'}
        </span>
      </div>
    </div>
  );
}

function GangSheetRow({ order }: { order: GangSheetOrder }) {
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  // Print files are private in Spaces, so the thumb comes through the
  // authenticated admin endpoint as a blob (it backfills the thumbnail
  // server-side for orders that predate thumb generation).
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [thumbFailed, setThumbFailed] = useState(false);
  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/gangsheet-store/admin/orders/${order.id}/thumb`, {
          headers: { Authorization: `Bearer ${localStorage.getItem('tsb_token') || ''}` },
        });
        if (!r.ok) throw new Error(`thumb ${r.status}`);
        const blob = await r.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setThumbUrl(objectUrl);
      } catch {
        if (!cancelled) setThumbFailed(true);
      }
    })();
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [order.id]);
  const when = order.paid_at || order.created_at;
  const size = order.length_ft ? `${order.length_ft} ft` : 'Gang sheet';
  const rush = order.tier === 'hot_rush' || order.tier === 'rush';
  // Row-click opens the gang sheet in the DTF queue, mirroring how quote and
  // invoice rows open their detail views.
  return (
    <tr onClick={() => navigate('/admin/dtf-orders')} className="hover:bg-gray-50 cursor-pointer">
      <td className="px-3 py-2">
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt={`Gang sheet for ${order.customer_name || 'order'} #${order.id}`}
            className="w-10 h-10 rounded border border-gray-200 shrink-0 object-cover object-top"
            // Checkerboard behind the transparent print file so white art
            // stays visible (and a flattened white background reads as the
            // solid block it really is).
            style={{ background: 'repeating-conic-gradient(#e5e7eb 0% 25%, #ffffff 0% 50%) 0 0 / 12px 12px' }}
          />
        ) : (
          <div className="w-10 h-10 rounded bg-gray-100 border border-gray-200 shrink-0 grid place-items-center text-[9px] text-gray-400 font-semibold">
            {thumbFailed ? 'FILE' : '…'}
          </div>
        )}
      </td>
      <td className="px-3 py-2 text-gray-600 whitespace-nowrap">
        {new Date(when).toLocaleDateString()}
      </td>
      <td className="px-3 py-2 whitespace-nowrap font-mono text-xs text-gray-500" title="Gang sheet order id">GS-{order.id}</td>
      {/* A gang sheet has no customer-entered date — its deadline is the
          turnaround tier it was bought under, counted from payment. */}
      <td className="px-3 py-2 whitespace-nowrap">
        <DueBadge
          value={gangSheetDue(order)}
          done={order.status === 'ready' || order.status === 'completed' || order.status === 'shipped'}
          hint={`${order.tier === 'hot_rush' ? 'Hot rush' : order.tier === 'rush' ? 'Rush' : 'Standard'} turnaround from payment`}
        />
      </td>
      <td className="px-3 py-2 text-gray-900">
        <div className="truncate" title={order.customer_name ?? ''}>{order.customer_name || '—'}</div>
        {order.customer_phone && (
          <a href={`tel:${order.customer_phone}`} className="text-[11px] text-gray-500 hover:text-red-600">
            {order.customer_phone}
          </a>
        )}
      </td>
      <td className="px-3 py-2 text-gray-600">
        <div className="truncate" title={order.customer_email ?? ''}>{order.customer_email || '—'}</div>
      </td>
      {/* The length IS the product here — it is what she chose and what she
          was charged for — so it gets its own line and never truncates. The
          badge and tier sit under it rather than competing for the same
          180px, which is what pushed "2 ft" out of view. */}
      <td className="px-3 py-2 text-gray-600">
        <div className="min-w-0" title={sheetTitle(order)}>
          <div className="flex items-center gap-1.5">
            <span className="inline-block px-1.5 py-0.5 rounded bg-red-50 text-red-700 text-[10px] font-semibold uppercase tracking-wide shrink-0">DTF</span>
            <span className="font-medium text-gray-900 whitespace-nowrap">{size} gang sheet</span>
          </div>
          <div className="text-[11px] text-gray-500 truncate">
            {sheetDims(order)}
            {rush && <span className="text-orange-600 font-semibold uppercase ml-1">{order.tier === 'hot_rush' ? 'Hot rush' : 'Rush'}</span>}
          </div>
        </div>
      </td>
      {/* One sheet is one sheet. The price rides in the product cell rather
          than here, because a dollar amount under a column headed "Qty" reads
          as a quantity at a glance. */}
      <td className="px-3 py-2 text-gray-600 text-right whitespace-nowrap">1</td>
      <td className="px-3 py-2 text-right whitespace-nowrap">
        <div className="text-gray-900">
          {order.price_cents != null ? `$${(order.price_cents / 100).toFixed(2)}` : '—'}
        </div>
        <div className={`text-[11px] ${order.paid_at ? 'text-green-700' : 'text-gray-400'}`}>
          {order.paid_at ? 'Paid in full' : 'Unpaid'}
        </div>
      </td>
      <td className="px-3 py-2 whitespace-nowrap">
        {/* Payment now lives in the Cost column alongside the quotes', so the
            badge here is purely the workflow state. */}
        <StatusBadge status={order.status} />
      </td>
      <td className="px-3 py-2 relative whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
        <button
          onClick={() => setMenuOpen((v) => !v)}
          className="inline-flex items-center gap-1 text-sm text-gray-700 hover:text-gray-900"
        >
          Actions <ChevronDown className="w-3.5 h-3.5" />
        </button>
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
            <div className="absolute right-2 top-8 z-20 w-44 rounded-lg border border-gray-200 bg-white py-1 shadow-lg">
              <button
                onClick={() => { setMenuOpen(false); navigate('/admin/dtf-orders'); }}
                className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 flex items-center gap-2 text-gray-700 font-medium"
              >
                <Eye className="w-3.5 h-3.5" /> Open order
              </button>
              {order.customer_email && (
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    window.location.href = `/admin?section=mail&composeTo=${encodeURIComponent(order.customer_email!)}&composeSubject=${encodeURIComponent(`Your DTF gang sheet order #${order.id}`)}`;
                  }}
                  className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 flex items-center gap-2 text-gray-700 font-medium"
                >
                  <Mail className="w-3.5 h-3.5" /> Email customer
                </button>
              )}
            </div>
          </>
        )}
      </td>
    </tr>
  );
}

// Tiny chip under the status badge answering "did we order the blanks yet?"
// blanks_status comes from the quotes list API (latest non-test PO for the
// quote). No PO → renders nothing, so pre-production rows stay clean.
function BlanksBadge({ status, poNumber }: { status?: string | null; poNumber?: string | null }) {
  if (!status) return null;
  const style =
    status === 'received' ? 'bg-green-50 text-green-700'
    : status === 'shipped' ? 'bg-blue-50 text-blue-700'
    : status === 'cancelled' ? 'bg-gray-100 text-gray-500 line-through'
    : 'bg-amber-50 text-amber-700'; // submitted / in_progress
  const label =
    status === 'received' ? 'blanks received'
    : status === 'shipped' ? 'blanks shipped'
    : status === 'cancelled' ? 'blanks cancelled'
    : 'blanks ordered';
  return (
    <span
      title={poNumber ? `PO ${poNumber} — ${status}` : `Blanks PO ${status}`}
      className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-medium whitespace-nowrap ${style}`}
    >
      {label}
    </span>
  );
}

// 'rejected' covers two opposite events — the customer turned us down, and
// we turned the job down — which read identically on the board and made the
// tab useless for either question. archive_reason already distinguishes
// them, so show that instead of the bare status.
const REJECTION_LABELS: Record<string, string> = {
  customer_declined: 'Customer declined',
  shop_declined: 'We passed',
};

// "Can I pull these off the shelf instead of ordering blanks?" — the whole
// reason shelf stock is tracked at all. Shown on a quote only when there's
// actually something to pull: an empty shelf match is noise on every other
// quote in the shop.
//
// The match is loose on purpose. A quote's garment reads "Gildan Softstyle
// Tee" and the shelf says "Gildan 64000"; requiring them to agree would mean
// never matching. Doc eyeballs the result — this is a prompt to go look, not
// an allocation.
function ShelfMatch({ productName }: { productName: string }) {
  // Match on the most distinctive token rather than the whole string, which
  // almost never appears verbatim on the shelf.
  const term = useMemo(() => {
    const words = (productName || '').split(/[^A-Za-z0-9]+/).filter((w) => w.length > 2);
    return words.sort((a, b) => b.length - a.length)[0] || '';
  }, [productName]);

  const { data } = useQuery({
    queryKey: ['admin', 'shelf-match', term],
    queryFn: () => matchShelfStock(term),
    enabled: term.length > 2,
    staleTime: 60_000,
  });

  const hits = data ?? [];
  if (hits.length === 0) return null;
  const total = hits.reduce((sum, r) => sum + r.qty, 0);

  return (
    <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
      <p className="text-xs font-semibold text-emerald-700 uppercase mb-1">
        On the shelf — {total} piece{total === 1 ? '' : 's'}
      </p>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {hits.slice(0, 8).map((r) => (
          <span key={r.id} className="text-sm text-emerald-900">
            <strong>{r.qty}</strong> × {r.style_name}
            {r.color ? ` ${r.color}` : ''}
            {r.size ? ` ${r.size.toUpperCase()}` : ''}
          </span>
        ))}
      </div>
      <p className="mt-1 text-[11px] text-emerald-700">
        Loose match on &ldquo;{term}&rdquo; — check it before you order blanks.
      </p>
    </div>
  );
}

function StatusBadge({ status, archiveReason }: { status: string; archiveReason?: string | null }) {
  const label = status === 'rejected' && archiveReason && REJECTION_LABELS[archiveReason]
    ? REJECTION_LABELS[archiveReason]
    : status.replace(/_/g, ' ');
  return (
    <span
      className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-medium capitalize ${
        STATUS_COLORS[status] ?? 'bg-gray-100 text-gray-800'
      }`}
    >
      {label}
    </span>
  );
}

function ShareMockupModal({
  mockup, onClose, onSent,
}: {
  mockup: Mockup;
  onClose: () => void;
  onSent: (approveUrl: string) => void;
}) {
  const [method, setMethod] = useState<'email' | 'sms'>('email');
  const [to, setTo] = useState<string>(mockup.customer_email || '');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);

  // Re-prefill (or clear) the recipient when the admin toggles email/SMS.
  // Phone isn't on the mockup row today, so SMS starts blank.
  function switchMethod(next: 'email' | 'sms') {
    setMethod(next);
    setTo(next === 'email' ? (mockup.customer_email || '') : '');
  }

  async function submit() {
    const recipient = to.trim();
    if (!recipient) { toast.error(`Enter ${method === 'email' ? 'an email' : 'a phone number'}`); return; }
    if (method === 'email' && !/.+@.+\..+/.test(recipient)) { toast.error('Invalid email'); return; }
    if (method === 'sms' && recipient.replace(/\D/g, '').length < 10) { toast.error('Invalid phone number'); return; }
    setSending(true);
    try {
      const result = await shareMockup(mockup.id, {
        method,
        to: recipient,
        message: message.trim() || null,
      });
      toast.success(`${method === 'email' ? 'Email' : 'Text'} sent to ${recipient}`);
      onSent(result.approve_url);
    } catch (err: any) {
      toast.error(err.message || 'Failed to send');
      setSending(false);
    }
  }

  const previewUrl = mockup.preview_image_url || mockup.product_image_url;
  const SMS_LIMIT = 140;
  const smsOverLimit = method === 'sms' && message.length > SMS_LIMIT;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 px-4 py-8"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex items-center gap-3 min-w-0">
            {previewUrl && (
              <img src={previewUrl} alt="" className="h-12 w-12 rounded-lg object-contain bg-gray-50 border border-gray-200" />
            )}
            <div className="min-w-0">
              <h3 className="font-display text-lg font-bold text-gray-900 truncate">Share mockup</h3>
              <p className="text-xs text-gray-500 truncate">{mockup.name || mockup.product_name || 'Mockup'}</p>
            </div>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 flex-shrink-0">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Method toggle */}
        <div className="grid grid-cols-2 gap-2 mb-4">
          <button
            type="button"
            onClick={() => switchMethod('email')}
            className={`rounded-lg border-2 px-3 py-2 text-sm font-medium transition ${
              method === 'email' ? 'border-orange-600 bg-orange-50 text-orange-700' : 'border-gray-200 hover:border-orange-300'
            }`}
          >
            Email
          </button>
          <button
            type="button"
            onClick={() => switchMethod('sms')}
            className={`rounded-lg border-2 px-3 py-2 text-sm font-medium transition ${
              method === 'sms' ? 'border-orange-600 bg-orange-50 text-orange-700' : 'border-gray-200 hover:border-orange-300'
            }`}
          >
            Text (SMS)
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-gray-600 mb-1">
              {method === 'email' ? 'Email address' : 'Phone number'}
            </label>
            <input
              type={method === 'email' ? 'email' : 'tel'}
              autoFocus
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder={method === 'email' ? 'name@example.com' : '(470) 555-0123'}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-orange-500"
              style={{ fontSize: '16px' }}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-gray-600 mb-1">
              Message <span className="text-gray-400 normal-case">(optional)</span>
              {method === 'sms' && (
                <span className={`ml-2 ${smsOverLimit ? 'text-red-600' : 'text-gray-400'}`}>
                  {message.length}/{SMS_LIMIT}
                </span>
              )}
            </label>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={3}
              placeholder={method === 'email' ? 'Optional note shown above the mockup…' : 'Optional text shown before the link…'}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 resize-none"
            />
          </div>
        </div>

        <div className="mt-5 flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={sending || smsOverLimit}
            className="rounded-lg bg-orange-600 px-5 py-2 text-sm font-bold text-white hover:bg-orange-700 disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {sending ? 'Sending…' : `Send ${method === 'email' ? 'email' : 'text'}`}
          </button>
        </div>
      </div>
    </div>
  );
}

type ReferralRow = { channel: string; sessions: number; quotes: number; completed: number; paid: number; collected: number };
function ReferralAnalyticsCard() {
  const [days, setDays] = useState(30);
  const query = useQuery({
    queryKey: ['admin', 'referral-analytics', days],
    queryFn: async (): Promise<{ days: number; channels: ReferralRow[] }> => {
      const response = await fetch('/api/quotes/admin/referral-analytics?days=' + days, {
        headers: { Authorization: 'Bearer ' + (localStorage.getItem('tsb_token') || '') },
      });
      if (!response.ok) throw new Error('Unable to load referral analytics');
      return response.json();
    },
    refetchInterval: 60000,
  });
  const rows = query.data?.channels || [];
  const ai = rows.filter(r => ['chatgpt','perplexity','gemini','copilot','claude','other_ai','google_ai'].includes(r.channel));
  const chat = rows.find(r => r.channel === 'chatgpt');
  const dollars = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  const labels: Record<string, string> = { chatgpt: 'ChatGPT', google_ai: 'Google AI', copilot: 'Microsoft Copilot', other_ai: 'Other AI', organic_search: 'Organic search', google_search: 'Google search', google_maps: 'Google Maps', unknown: 'Unknown' };
  return (
    <section className="my-4 rounded-xl border bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold text-lg">AI Referral Analytics</h2>
        <select aria-label="Referral reporting period" className="rounded-lg border p-2 text-sm" value={days} onChange={e => setDays(Number(e.target.value))}>
          <option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value={365}>Last year</option>
        </select>
      </div>
      {query.isLoading ? <p className="py-4 text-sm">Loading referral data…</p> : query.isError ? <button className="py-4 text-red-700 text-sm" onClick={() => query.refetch()}>Could not load referral data. Retry</button> : <>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 my-3">
          {[['ChatGPT sessions', chat?.sessions || 0], ['ChatGPT quotes', chat?.quotes || 0], ['ChatGPT collected', dollars(chat?.collected || 0)], ['All AI collected', dollars(ai.reduce((sum,r) => sum + r.collected, 0))]].map(([label,value]) => <div key={String(label)} className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-600">{label}</p><p className="font-bold text-lg">{value}</p></div>)}
        </div>
        <div className="space-y-2">
          {[...rows].sort((a,b) => b.collected - a.collected || b.quotes - a.quotes).map(r => <div key={r.channel} className="border rounded-lg p-3">
            <div className="flex justify-between gap-2 font-semibold text-sm"><span className="capitalize">{labels[r.channel] || r.channel.replace(/_/g, ' ')}</span><span>{dollars(r.collected)}</span></div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2 text-xs text-gray-600"><span>{r.sessions} sessions</span><span>{r.quotes} quotes</span><span>{r.paid} paid</span><span>{r.completed} completed</span></div>
          </div>)}
          {!rows.length && <p className="text-sm text-gray-500">No referral activity recorded for this period.</p>}
        </div>
        <p className="mt-3 text-xs text-gray-500">Sessions are detected visits; quotes use customer-reported source first, then detected source. Collected amounts are lifetime payments for quotes created in the selected period, using existing order payment records. Untracked calls and other order paths may be missing.</p>
      </>}
    </section>
  );
}
