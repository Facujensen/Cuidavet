(function (global) {
  'use strict';

  const DB_NAME = 'cuidavet_offline_v1';
  const DB_VERSION = 1;
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        return reject(new Error('IndexedDB no disponible en este navegador.'));
      }
      const req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('snapshots')) {
          db.createObjectStore('snapshots', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('cola_sync')) {
          const store = db.createObjectStore('cola_sync', { keyPath: 'sync_id' });
          store.createIndex('vetId', 'vetId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('No se pudo abrir IndexedDB.'));
    });
    return dbPromise;
  }

  function generarSyncId(vetId) {
    const rnd = Math.random().toString(36).slice(2, 8);
    return `cv_${vetId}_${Date.now()}_${rnd}`;
  }

  async function guardarSnapshot(vetId, nombre, data) {
    if (!vetId) return;
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('snapshots', 'readwrite');
        tx.objectStore('snapshots').put({
          key: `${vetId}:${nombre}`,
          vetId: Number(vetId),
          nombre,
          data,
          actualizado_en: new Date().toISOString()
        });
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {}
  }

  async function leerSnapshot(vetId, nombre) {
    if (!vetId) return null;
    try {
      const db = await openDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('snapshots', 'readonly');
        const req = tx.objectStore('snapshots').get(`${vetId}:${nombre}`);
        req.onsuccess = () => resolve(req.result ? req.result.data : null);
        req.onerror = () => reject(req.error);
      });
    } catch (_) {
      return null;
    }
  }

  async function encolarOperacion({ vetId, tipo, payload, resumenUi }) {
    const db = await openDb();
    const item = {
      sync_id: generarSyncId(vetId),
      vetId: Number(vetId),
      tipo: String(tipo).toUpperCase(),
      payload: payload || {},
      resumen_ui: resumenUi || tipo,
      creado_en: new Date().toISOString(),
      intentos: 0,
      ultimo_error: ''
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction('cola_sync', 'readwrite');
      tx.objectStore('cola_sync').put(item);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    return item;
  }

  async function listarCola(vetId) {
    if (!vetId) return [];
    try {
      const db = await openDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('cola_sync', 'readonly');
        const idx = tx.objectStore('cola_sync').index('vetId');
        const req = idx.getAll(Number(vetId));
        req.onsuccess = () => {
          const arr = Array.isArray(req.result) ? req.result : [];
          arr.sort((a, b) => String(a.creado_en).localeCompare(String(b.creado_en)));
          resolve(arr);
        };
        req.onerror = () => reject(req.error);
      });
    } catch (_) {
      return [];
    }
  }

  async function eliminarDeCola(syncIds) {
    if (!syncIds || !syncIds.length) return;
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('cola_sync', 'readwrite');
      const store = tx.objectStore('cola_sync');
      for (const id of syncIds) store.delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  let sincronizando = false;

  async function sincronizarCola(vetId, apiFetchFn) {
    if (!vetId || sincronizando || !navigator.onLine) {
      return { omitido: true, procesadas: 0, pendientes: (await listarCola(vetId)).length };
    }
    const cola = await listarCola(vetId);
    if (!cola.length) return { ok: true, procesadas: 0, pendientes: 0 };

    sincronizando = true;
    try {
      const r = await apiFetchFn(`/api/vet/${vetId}/sync`, {
        method: 'POST',
        body: JSON.stringify({
          operaciones: cola.map((c) => ({
            sync_id: c.sync_id,
            tipo: c.tipo,
            payload: c.payload
          }))
        })
      });
      if (!r.ok) {
        return { ok: false, procesadas: 0, pendientes: cola.length };
      }
      const data = await r.json().catch(() => ({}));
      const resultados = Array.isArray(data.resultados) ? data.resultados : [];
      const exitosos = resultados.filter((x) => x.ok && x.sync_id).map((x) => x.sync_id);
      if (exitosos.length) {
        await eliminarDeCola(exitosos);
      }
      const restantes = await listarCola(vetId);
      return {
        ok: true,
        procesadas: exitosos.length,
        pendientes: restantes.length,
        resultados
      };
    } catch (_) {
      return { ok: false, procesadas: 0, pendientes: cola.length };
    } finally {
      sincronizando = false;
    }
  }

  function registrarServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }

  global.CuidaVetOffline = {
    guardarSnapshot,
    leerSnapshot,
    encolarOperacion,
    listarCola,
    sincronizarCola,
    registrarServiceWorker
  };
})(window);
