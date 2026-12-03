/**
 * Campus Manager - Supabase Cloud Sync Module
 * Syncs attendance, timetable, syllabus, exams, and todos while keeping
 * browser localStorage as the fast primary offline-first store.
 */
(function (global) {
  'use strict';

  const TABLES = ['attendance', 'timetable', 'syllabus', 'exams', 'todos'];
  let cachedClient = null;
  let cachedKeySignature = '';

  function getClient(url, anonKey) {
    const cleanUrl = String(url || '').trim().replace(/\/+$/, '');
    const cleanKey = String(anonKey || '').trim();
    if (!cleanUrl || !cleanKey || !global.supabase || !global.supabase.createClient) {
      return null;
    }

    const sig = `${cleanUrl}|${cleanKey}`;
    if (!cachedClient || cachedKeySignature !== sig) {
      cachedClient = global.supabase.createClient(cleanUrl, cleanKey, {
        auth: { persistSession: false }
      });
      cachedKeySignature = sig;
    }
    return cachedClient;
  }

  function isConfigured(settings) {
    return Boolean(
      settings &&
      String(settings.supabaseUrl || '').trim() &&
      String(settings.supabaseAnonKey || '').trim() &&
      global.supabase &&
      global.supabase.createClient
    );
  }

  function toDbRow(table, item, workspaceId) {
    const now = new Date().toISOString();
    const ws = String(workspaceId || 'default_student').trim() || 'default_student';

    switch (table) {
      case 'attendance':
        return {
          id: item.id,
          workspace_id: ws,
          subject_name: item.subjectName || '',
          subject_code: item.subjectCode || '',
          total_classes: Number(item.totalClasses) || 0,
          attended_classes: Number(item.attendedClasses) || 0,
          updated_at: now
        };
      case 'timetable':
        return {
          id: item.id,
          workspace_id: ws,
          day: item.day || 'Monday',
          start_time: item.startTime || '09:00',
          end_time: item.endTime || '10:00',
          subject_name: item.subjectName || '',
          room: item.room || '',
          class_type: item.classType || 'Lecture',
          updated_at: now
        };
      case 'syllabus':
        return {
          id: item.id,
          workspace_id: ws,
          subject_name: item.subjectName || '',
          unit_title: item.unitTitle || '',
          topics: Array.isArray(item.topics) ? item.topics : [],
          excluded_topics: Array.isArray(item.excludedTopics) ? item.excludedTopics : [],
          updated_at: now
        };
      case 'exams':
        return {
          id: item.id,
          workspace_id: ws,
          exam_date: item.examDate || '',
          exam_time: item.examTime || '',
          subject_name: item.subjectName || '',
          exam_type: item.examType || 'End-Term',
          updated_at: now
        };
      case 'todos':
        return {
          id: item.id,
          workspace_id: ws,
          title: item.title || '',
          time_slot: item.timeSlot || '',
          priority: item.priority || 'Revision',
          subject_name: item.subjectName || '',
          notes: item.notes || '',
          completed: Boolean(item.completed),
          created_at: item.createdAt || now,
          updated_at: now
        };
      default:
        return item;
    }
  }

  function fromDbRow(table, row) {
    switch (table) {
      case 'attendance':
        return {
          id: row.id,
          subjectName: row.subject_name || '',
          subjectCode: row.subject_code || '',
          totalClasses: Number(row.total_classes) || 0,
          attendedClasses: Number(row.attended_classes) || 0
        };
      case 'timetable':
        return {
          id: row.id,
          day: row.day || 'Monday',
          startTime: row.start_time || '09:00',
          endTime: row.end_time || '10:00',
          subjectName: row.subject_name || '',
          room: row.room || '',
          classType: row.class_type || 'Lecture'
        };
      case 'syllabus':
        return {
          id: row.id,
          subjectName: row.subject_name || '',
          unitTitle: row.unit_title || '',
          topics: Array.isArray(row.topics) ? row.topics : [],
          excludedTopics: Array.isArray(row.excluded_topics) ? row.excluded_topics : []
        };
      case 'exams':
        return {
          id: row.id,
          examDate: row.exam_date || '',
          examTime: row.exam_time || '',
          subjectName: row.subject_name || '',
          examType: row.exam_type || 'End-Term'
        };
      case 'todos':
        return {
          id: row.id,
          title: row.title || '',
          timeSlot: row.time_slot || '',
          priority: row.priority || 'Revision',
          subjectName: row.subject_name || '',
          notes: row.notes || '',
          completed: Boolean(row.completed),
          createdAt: row.created_at || new Date().toISOString()
        };
      default:
        return row;
    }
  }

  async function testConnection(url, anonKey) {
    const client = getClient(url, anonKey);
    if (!client) {
      throw new Error('Supabase URL, Anon Key, or Supabase SDK is unavailable.');
    }

    const { error } = await client.from('attendance').select('id').limit(1);
    if (error) {
      throw new Error(error.message || 'Failed to query Supabase tables. Did you run schema.sql?');
    }
    return true;
  }

  async function syncTable(table, items, settings) {
    if (!TABLES.includes(table) || !isConfigured(settings)) {
      return { synced: false, reason: 'not_configured' };
    }

    const client = getClient(settings.supabaseUrl, settings.supabaseAnonKey);
    if (!client) return { synced: false, reason: 'client_unavailable' };

    const ws = String(settings.workspaceId || 'default_student').trim() || 'default_student';
    const list = Array.isArray(items) ? items : [];

    if (list.length > 0) {
      const rows = list.map((item) => toDbRow(table, item, ws));
      const { error: upsertErr } = await client.from(table).upsert(rows, { onConflict: 'id' });
      if (upsertErr) throw new Error(`${table} upsert failed: ${upsertErr.message}`);
    }

    // Remove deleted rows from this workspace so cloud matches local state
    const { data: existingRows, error: fetchErr } = await client
      .from(table)
      .select('id')
      .eq('workspace_id', ws);

    if (fetchErr) throw new Error(`${table} cleanup fetch failed: ${fetchErr.message}`);

    const activeIds = new Set(list.map((i) => i.id));
    const staleIds = (existingRows || []).map((r) => r.id).filter((id) => !activeIds.has(id));

    if (staleIds.length > 0) {
      const { error: delErr } = await client
        .from(table)
        .delete()
        .eq('workspace_id', ws)
        .in('id', staleIds);
      if (delErr) throw new Error(`${table} delete failed: ${delErr.message}`);
    }

    return { synced: true };
  }

  async function syncAll(dataState, settings) {
    if (!isConfigured(settings)) {
      return { synced: false, reason: 'not_configured' };
    }
    await Promise.all(TABLES.map((t) => syncTable(t, dataState[t] || [], settings)));
    return { synced: true };
  }

  async function pullAll(settings) {
    if (!isConfigured(settings)) {
      throw new Error('Configure Supabase URL and Anon Key first.');
    }

    const client = getClient(settings.supabaseUrl, settings.supabaseAnonKey);
    const ws = String(settings.workspaceId || 'default_student').trim() || 'default_student';

    const results = await Promise.all(
      TABLES.map(async (table) => {
        const { data, error } = await client
          .from(table)
          .select('*')
          .eq('workspace_id', ws);
        if (error) throw new Error(`Pull ${table} failed: ${error.message}`);
        return [table, (data || []).map((row) => fromDbRow(table, row))];
      })
    );

    return Object.fromEntries(results);
  }

  global.SupabaseSync = {
    TABLES,
    isConfigured,
    testConnection,
    syncTable,
    syncAll,
    pullAll
  };
})(window);
