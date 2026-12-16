// The live backend: Supabase Auth, PostgREST reads and the v2 write functions.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Backend } from './backend';
import { ConflictError, NotMemberError } from './backend';
import type {
  CatalogueItem, DirectoryEntry, Lists, MaterialUse, Member, Profile, QueueEntry, Release, Snapshot, StaffRole, Ticket, TicketEvent,
} from '../types';

interface DbError { message?: string; code?: string; details?: string }

function fail(error: DbError | null): void {
  if (!error) return;
  if (error.code === '40001') throw new ConflictError();
  throw new Error(error.message || 'The request failed. Check your connection and try again.');
}

export function liveBackend(url: string, publishableKey: string): Backend {
  const sb: SupabaseClient = createClient(url, publishableKey, {
    // Sessions end when the tab closes: staff often share devices.
    auth: { storage: window.sessionStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  const userId = async () => (await sb.auth.getSession()).data.session?.user.id ?? null;

  async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await sb.rpc(fn, args);
    fail(error);
    return data as T;
  }

  async function edge(body: Record<string, unknown>): Promise<Record<string, string>> {
    const { data, error } = await sb.functions.invoke('energy-members', { body });
    if (error) {
      // The function answers with {message}; show that rather than a generic HTTP error.
      const res = (error as { context?: Response }).context;
      const parsed = res ? await res.json().catch(() => null) : null;
      throw new Error(parsed?.message || error.message);
    }
    return data;
  }

  return {
    mode: 'live',
    async hasSession() { return !!(await userId()); },
    async signIn(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Email or password is incorrect.' : error.message);
    },
    async signOut() { await sb.auth.signOut(); },
    async requestPasswordReset(email) {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      fail(error);
    },
    async setOwnPassword(password) {
      const { error } = await sb.auth.updateUser({ password });
      fail(error);
    },

    async load(): Promise<Snapshot> {
      const uid = await userId();
      if (!uid) throw new NotMemberError();
      const [profiles, tickets, events, materials, refs, catalogue, directory, roles] = await Promise.all([
        sb.from('profiles').select('id,name,role,active').order('name'),
        sb.from('tickets').select('*').order('created_at', { ascending: false, nullsFirst: false }),
        // Insertion order is the true order; imported entries may have no time.
        sb.from('ticket_events').select('*').order('id'),
        sb.from('ticket_materials').select('*').order('id'),
        sb.from('ref_values').select('list_key,value,sort,selectable').order('list_key').order('sort'),
        sb.from('material_catalogue').select('name,unit').eq('active', true).order('sort'),
        sb.from('staff_directory').select('email,name,source_role,source_active,notes').order('name'),
        sb.from('staff_roles').select('key,label,sort,runs_tickets,invoice_eligible').order('sort'),
      ]);
      for (const r of [profiles, tickets, events, materials, refs, catalogue, directory, roles]) fail(r.error);
      const all = profiles.data as Profile[];
      const me = all.find((p) => p.id === uid && p.active);
      if (!me) throw new NotMemberError();
      const lists: Lists = {};
      for (const r of refs.data as { list_key: string; value: string; selectable: boolean }[]) {
        (lists[r.list_key] ??= []).push({ value: r.value, selectable: r.selectable });
      }
      return {
        me, profiles: all, lists, roles: roles.data as StaffRole[],
        tickets: tickets.data as Ticket[],
        events: events.data as TicketEvent[],
        materials: (materials.data as MaterialUse[]).map((m) => ({ ...m, qty: Number(m.qty) })),
        catalogue: catalogue.data as CatalogueItem[],
        directory: directory.data as DirectoryEntry[],
      };
    },
    async myMembership() {
      const uid = await userId();
      if (!uid) return null;
      const { data, error } = await sb.from('profiles').select('role,active').eq('id', uid).maybeSingle();
      if (error) throw new Error(error.message);
      return data as Pick<Profile, 'role' | 'active'> | null;
    },

    createTicket: (id, t) => rpc('create_ticket', { p_id: id, p_ticket: t }),
    updateTicket: (id, version, changes, note) => rpc('update_ticket', { p_id: id, p_version: version, p_changes: changes, p_note: note ?? null }),
    addNote: async (id, type, activity, completion, note) => { await rpc('add_ticket_note', { p_id: id, p_type: type, p_activity: activity, p_completion: completion, p_note: note }); },
    recordTechnical: (id, version, a) => rpc('record_technical_activity', { p_id: id, p_version: version, p: a }),
    recordCustomer: (id, version, u) => rpc('record_customer_update', { p_id: id, p_version: version, p: u }),
    addMaterial: async (id, material, qty) => { await rpc('add_ticket_material', { p_id: id, p_material: material, p_qty: qty }); },

    subscribe(onChange) {
      const channel = sb.channel('service-desk');
      for (const table of ['tickets', 'ticket_events', 'ticket_materials']) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => onChange());
      }
      channel.subscribe();
      return () => { void sb.removeChannel(channel); };
    },

    admin: {
      members: () => rpc<Member[]>('list_energy_members', {}),
      updateMember: async (id, role, active) => { await rpc('admin_update_member', { p_id: id, p_role: role, p_active: active }); },
      async queue() {
        const [q, r] = await Promise.all([
          sb.from('energy_invitation_queue').select('*').order('name'),
          sb.from('energy_invitation_release').select('approved,approval_reference'),
        ]);
        fail(q.error); fail(r.error);
        return { queue: q.data as QueueEntry[], release: (r.data?.[0] as Release) ?? { approved: false, approval_reference: '' } };
      },
      stage: async (email, name, role, notes, included) => { await rpc('energy_stage_invitation', { p_email: email, p_name: name, p_role: role, p_notes: notes, p_included: included }); },
      setRelease: async (approved, reference) => { await rpc('energy_set_invitation_release', { p_approved: approved, p_reference: reference }); },
      markSent: async (email) => { await rpc('energy_mark_invitation_sent', { p_email: email }); },
      invite: async (email, name, role) => (await edge({ email, name, role })).message,
      async setupLink(memberId) {
        const r = await edge({ action: 'recovery_link', member_id: memberId });
        return { link: r.action_link, email: r.email };
      },
      setMemberPassword: async (memberId, password) => (await edge({ action: 'set_member_password', member_id: memberId, password })).message,
    },
  };
}
