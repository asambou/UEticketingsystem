import type {
  CustomerUpdate, AccessOverview, SalesAccount, SalesAccountInput, StockLot, StockProduct, StockStore, StockStoreDetails, Area, NewSalesEntry, SalesEntry, Deal, DealCost, DealDraft, DealLine, InvoiceDocument, InvoiceDraft, InvoiceLevel, InvoiceLineInput, InvoiceSettings, Member, NewTicket,
  Profile, QueueEntry, Release, Role, Snapshot, TechnicalActivity, Ticket, TicketChanges,
} from '../types';

/** Raised when a ticket or document changed since it was loaded (database error 40001). */
export class ConflictError extends Error {
  constructor() { super('Someone else changed this record. It has been reloaded; check it and try again.'); }
}
/** Raised when the signed-in account has no active staff profile. */
export class NotMemberError extends Error {
  constructor() { super('Your account is not an active staff member. Ask an administrator to approve your access.'); }
}

export interface Backend {
  readonly mode: 'live' | 'demo';
  /** True when a session exists (signed in), whether or not it is an approved member. */
  hasSession(): Promise<boolean>;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  requestPasswordReset(email: string): Promise<void>;
  setOwnPassword(password: string): Promise<void>;
  load(): Promise<Snapshot>;
  /** Current role and active flag of the signed-in profile, or null if it no longer exists. */
  myMembership(): Promise<Pick<Profile, 'role' | 'active'> | null>;

  createTicket(id: string, t: NewTicket): Promise<Ticket>;
  updateTicket(id: string, version: number, changes: TicketChanges, note?: string): Promise<Ticket>;
  addNote(id: string, type: string, activity: string, completion: string, note: string): Promise<void>;
  recordTechnical(id: string, version: number, a: TechnicalActivity): Promise<Ticket>;
  recordCustomer(id: string, version: number, u: CustomerUpdate): Promise<Ticket>;
  addMaterial(id: string, material: string, qty: number): Promise<void>;
  /** Adds an item to the materials list (staff who run tickets). */
  addCatalogueItem(name: string, unit: string): Promise<void>;

  /** Calls back when tickets, history or materials change anywhere. Returns an unsubscribe function. */
  subscribe(onChange: () => void): () => void;

  invoicing: {
    /** Creates (version null) or replaces a draft. Totals are calculated by the database. */
    save(id: string, version: number | null, doc: InvoiceDraft, lines: InvoiceLineInput[]): Promise<InvoiceDocument>;
    submit(id: string, version: number): Promise<InvoiceDocument>;
    review(id: string, version: number, approve: boolean, note: string): Promise<InvoiceDocument>;
    convert(id: string, version: number, newId: string): Promise<InvoiceDocument>;
    pay(invoiceId: string, receiptId: string, amount: number, date: string, method: string, reference: string): Promise<InvoiceDocument>;
    cancel(id: string, version: number, note: string): Promise<InvoiceDocument>;
    /** Owner only. */
    updateSettings(s: InvoiceSettings): Promise<void>;
    setStamp(image: string | null): Promise<void>;
  };

  deals: {
    save(id: string, version: number | null, deal: DealDraft, lines: DealLine[], costs: DealCost[]): Promise<Deal>;
    askOk(id: string, version: number): Promise<Deal>;
    review(id: string, version: number, approve: boolean, note: string): Promise<Deal>;
    /** Makes a draft proforma from the deal; returns the proforma. */
    convert(id: string, version: number, docId: string): Promise<InvoiceDocument>;
    markLost(id: string, version: number, note: string): Promise<Deal>;
  };

  sales: {
    add(id: string, e: NewSalesEntry): Promise<SalesEntry>;
    cancel(id: string, reason: string): Promise<SalesEntry>;
    /** NAWEC spares, monthly O&M, tenders, old debts. version null adds a row. */
    saveAccount(id: string, version: number | null, row: SalesAccountInput): Promise<SalesAccount>;
    cancelAccount(id: string, version: number, reason: string): Promise<SalesAccount>;
  };

  /** Stock (migration 018). Writes need stock write access, except marking stock on a ticket you may update. */
  stock: {
    saveStore(id: string, name: string, active: boolean): Promise<StockStore>;
    /** Person in charge, contact, location, opening hours (migration 019). */
    saveStoreDetails(id: string, d: StockStoreDetails): Promise<StockStore>;
    saveProduct(id: string, p: Pick<StockProduct, 'name' | 'unit' | 'category' | 'tracking' | 'reorder_level' | 'active'>): Promise<StockProduct>;
    /** Returns the new stock IDs: one per unit, or one for the batch. */
    receive(product: string, store: string, qty: number, unitCost: number | null, serials: string[], supplier: string, note: string): Promise<StockLot[]>;
    transfer(codes: string, qty: number | null, from: string, to: string, note: string): Promise<number>;
    issue(codes: string, qty: number | null, note: string): Promise<number>;
    count(code: string, store: string, counted: number, note: string): Promise<number>;
    returnMove(moveId: number, store: string, note: string): Promise<void>;
    resolveWarning(id: number): Promise<void>;
    useOnTicket(ticketId: string, codes: string, qty: number | null): Promise<number>;
    /** A cash sale of stock: records the sale and takes the stock out. */
    sale(id: string, line: string, date: string, customer: string, codes: string, qty: number | null, unitPrice: number, currency: string, note: string): Promise<void>;
  };

  /** Groups: owners only. */
  access: {
    overview(): Promise<AccessOverview>;
    createGroup(label: string): Promise<string>;
    setRight(group: string, area: Area, level: InvoiceLevel): Promise<void>;
    setMember(group: string, profileId: string, member: boolean): Promise<void>;
    setApprover(profileId: string, approver: boolean): Promise<void>;
  };

  admin: {
    members(): Promise<Member[]>;
    updateMember(id: string, role: Role, active: boolean): Promise<void>;
    queue(): Promise<{ queue: QueueEntry[]; release: Release }>;
    stage(email: string, name: string, role: Role, notes: string, included: boolean): Promise<void>;
    setRelease(approved: boolean, reference: string): Promise<void>;
    markSent(email: string): Promise<void>;
    invite(email: string, name: string, role: Role): Promise<string>;
    setupLink(memberId: string): Promise<{ link: string; email: string }>;
    setMemberPassword(memberId: string, password: string): Promise<string>;
  } | null;
}
