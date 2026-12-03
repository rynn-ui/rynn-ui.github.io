const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds
} = require("@firebase/rules-unit-testing");
const {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  collection,
  writeBatch,
  serverTimestamp
} = require("firebase/firestore");

let testEnv;

function dbFor(context) {
  return context.firestore();
}

function userDoc(uid, overrides) {
  return Object.assign({
    displayName: "Alice",
    photoURL: "",
    email: "alice@example.com",
    createdAt: new Date(),
    lastSeen: new Date(),
    banned: false,
    uploadCountToday: 0,
    lastUploadDay: ""
  }, overrides || {});
}

function pluginDoc(overrides) {
  return Object.assign({
    type: "kfpack",
    name: "Glow Suite",
    author: "Alice",
    description: "A test suite.",
    tags: ["glow"],
    screenshotURL: "",
    version: "1.0.0",
    versionCode: 1,
    effects: [],
    paramsPreview: "",
    status: "pending",
    rejectReason: "",
    uploaderUid: "alice",
    uploaderName: "Alice",
    fileRepoPath: "files/kfpack/glow-suite-1.0.0.kfpack",
    fileSize: 1024,
    downloadCount: 0,
    featured: false,
    ratingAvg: 0,
    ratingCount: 0,
    submittedAt: serverTimestamp(),
    reviewedAt: null
  }, overrides || {});
}

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: "keyflaw",
    firestore: {
      rules: fs.readFileSync(path.join(__dirname, "..", "firestore.rules"), "utf8"),
      host: "127.0.0.1",
      port: 8080
    }
  });
});

after(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

test("public can read the catalog and approved plugins only", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = dbFor(context);
    await setDoc(doc(db, "catalog/main"), { plugins: [], apps: [] });
    await setDoc(doc(db, "plugins/glow-suite"), pluginDoc({ status: "approved", reviewedAt: new Date() }));
    await setDoc(doc(db, "plugins/hidden-suite"), pluginDoc({ status: "pending" }));
  });

  const db = dbFor(testEnv.unauthenticatedContext());
  await assertSucceeds(getDoc(doc(db, "catalog/main")));
  await assertSucceeds(getDoc(doc(db, "plugins/glow-suite")));
  await assertFails(getDoc(doc(db, "plugins/hidden-suite")));
});

test("a user can create and update only their own profile", async () => {
  const db = dbFor(testEnv.authenticatedContext("alice", { email: "alice@example.com", name: "Alice" }));
  const ref = doc(db, "users/alice");

  await assertSucceeds(setDoc(ref, userDoc("alice", {
    createdAt: serverTimestamp(),
    lastSeen: serverTimestamp()
  })));
  await assertSucceeds(updateDoc(ref, {
    displayName: "Alice Updated",
    lastSeen: serverTimestamp()
  }));
  await assertFails(updateDoc(ref, {
    banned: true,
    lastSeen: serverTimestamp()
  }));
  await assertFails(setDoc(doc(db, "users/bob"), userDoc("bob", {
    createdAt: serverTimestamp(),
    lastSeen: serverTimestamp()
  })));
});

test("a user cannot create a profile with elevated counters", async () => {
  const db = dbFor(testEnv.authenticatedContext("alice", { email: "alice@example.com", name: "Alice" }));
  const ref = doc(db, "users/alice");

  await assertFails(setDoc(ref, userDoc("alice", {
    banned: true,
    createdAt: serverTimestamp(),
    lastSeen: serverTimestamp()
  })));
  await assertFails(setDoc(ref, userDoc("alice", {
    uploadCountToday: 3,
    createdAt: serverTimestamp(),
    lastSeen: serverTimestamp()
  })));
});

test("login audit logs are self-authored only", async () => {
  const db = dbFor(testEnv.authenticatedContext("alice", { email: "alice@example.com", name: "Alice" }));
  const logs = collection(db, "auditLogs");

  await assertSucceeds(addDoc(logs, {
    actorUid: "alice",
    actorName: "Alice",
    action: "login",
    targetType: "session",
    targetId: "alice",
    details: "Google sign-in",
    at: serverTimestamp()
  }));
  await assertFails(addDoc(logs, {
    actorUid: "bob",
    actorName: "Bob",
    action: "login",
    targetType: "session",
    targetId: "alice",
    details: "Google sign-in",
    at: serverTimestamp()
  }));
  await assertFails(addDoc(logs, {
    actorUid: "alice",
    actorName: "Alice",
    action: "upload",
    targetType: "plugin",
    targetId: "glow-suite",
    details: "Not a login",
    at: serverTimestamp()
  }));
});

test("a valid upload creates the pending marker and plugin in one batch", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(dbFor(context), "users/alice"), userDoc("alice"));
  });

  const db = dbFor(testEnv.authenticatedContext("alice", { email: "alice@example.com", name: "Alice" }));
  const batch = writeBatch(db);
  batch.set(doc(db, "pendingUploads/alice"), {
    pluginId: "glow-suite",
    type: "kfpack",
    at: serverTimestamp()
  });
  batch.set(doc(db, "plugins/glow-suite"), pluginDoc());
  await assertSucceeds(batch.commit());
});

test("uploads without a pending marker, with a ban, or over quota fail", async () => {
  const db = dbFor(testEnv.authenticatedContext("alice", { email: "alice@example.com", name: "Alice" }));

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(dbFor(context), "users/alice"), userDoc("alice"));
  });
  await assertFails(setDoc(doc(db, "plugins/no-marker"), pluginDoc({
    uploaderUid: "alice",
    submittedAt: serverTimestamp()
  })));

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(dbFor(context), "users/alice"), userDoc("alice", { banned: true }));
  });
  const bannedBatch = writeBatch(db);
  bannedBatch.set(doc(db, "pendingUploads/alice"), {
    pluginId: "banned-suite",
    type: "kfpack",
    at: serverTimestamp()
  });
  bannedBatch.set(doc(db, "plugins/banned-suite"), pluginDoc({ name: "Banned Suite" }));
  await assertFails(bannedBatch.commit());

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(dbFor(context), "users/alice"), userDoc("alice", { uploadCountToday: 3 }));
  });
  const quotaBatch = writeBatch(db);
  quotaBatch.set(doc(db, "pendingUploads/alice"), {
    pluginId: "quota-suite",
    type: "kfpack",
    at: serverTimestamp()
  });
  quotaBatch.set(doc(db, "plugins/quota-suite"), pluginDoc({ name: "Quota Suite" }));
  await assertFails(quotaBatch.commit());
});

test("owners can read pending uploads, other users cannot", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = dbFor(context);
    await setDoc(doc(db, "users/alice"), userDoc("alice"));
    await setDoc(doc(db, "users/bob"), userDoc("bob", { displayName: "Bob", email: "bob@example.com" }));
    await setDoc(doc(db, "plugins/hidden-suite"), pluginDoc({ status: "pending" }));
  });

  const aliceDb = dbFor(testEnv.authenticatedContext("alice"));
  const bobDb = dbFor(testEnv.authenticatedContext("bob"));

  await assertSucceeds(getDoc(doc(aliceDb, "plugins/hidden-suite")));
  await assertFails(getDoc(doc(bobDb, "plugins/hidden-suite")));
});

test("ratings require a signed-in, unbanned user on an approved plugin", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = dbFor(context);
    await setDoc(doc(db, "users/alice"), userDoc("alice"));
    await setDoc(doc(db, "users/banned"), userDoc("banned", { banned: true }));
    await setDoc(doc(db, "plugins/glow-suite"), pluginDoc({ status: "approved", reviewedAt: new Date() }));
    await setDoc(doc(db, "plugins/pending-suite"), pluginDoc({ status: "pending" }));
  });

  const db = dbFor(testEnv.authenticatedContext("alice"));
  const validRating = {
    stars: 5,
    comment: "Great effect.",
    displayName: "Alice",
    updatedAt: serverTimestamp()
  };

  await assertSucceeds(setDoc(doc(db, "plugins/glow-suite/ratings/alice"), validRating));
  await assertFails(setDoc(doc(db, "plugins/glow-suite/ratings/bob"), validRating));
  await assertFails(setDoc(doc(db, "plugins/glow-suite/ratings/alice"), Object.assign({}, validRating, {
    stars: 0,
    updatedAt: serverTimestamp()
  })));
  await assertFails(setDoc(doc(db, "plugins/pending-suite/ratings/alice"), Object.assign({}, validRating, {
    updatedAt: serverTimestamp()
  })));

  const bannedDb = dbFor(testEnv.authenticatedContext("banned"));
  await assertFails(setDoc(doc(bannedDb, "plugins/glow-suite/ratings/banned"), Object.assign({}, validRating, {
    updatedAt: serverTimestamp()
  })));

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(dbFor(context), "admins/root"), { active: true });
  });
  const adminDb = dbFor(testEnv.authenticatedContext("root"));
  await assertSucceeds(updateDoc(doc(adminDb, "plugins/glow-suite/ratings/alice"), {
    comment: "Edited by moderator.",
    updatedAt: serverTimestamp()
  }));
});

test("reports only accept approved plugins and admin writes stay gated", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = dbFor(context);
    await setDoc(doc(db, "users/alice"), userDoc("alice"));
    await setDoc(doc(db, "admins/root"), { active: true });
    await setDoc(doc(db, "plugins/glow-suite"), pluginDoc({ status: "approved", reviewedAt: new Date() }));
    await setDoc(doc(db, "plugins/pending-suite"), pluginDoc({ status: "pending" }));
  });

  const db = dbFor(testEnv.authenticatedContext("alice"));
  const report = {
    pluginId: "glow-suite",
    reporterUid: "alice",
    reason: "broken",
    details: "It does not load.",
    status: "open",
    at: serverTimestamp()
  };

  await assertSucceeds(setDoc(doc(db, "reports/report-1"), report));
  await assertFails(setDoc(doc(db, "reports/report-2"), Object.assign({}, report, {
    pluginId: "pending-suite",
    at: serverTimestamp()
  })));
  await assertFails(updateDoc(doc(db, "plugins/glow-suite"), {
    status: "rejected",
    reviewedAt: serverTimestamp()
  }));

  const adminDb = dbFor(testEnv.authenticatedContext("root"));
  await assertSucceeds(updateDoc(doc(adminDb, "plugins/glow-suite"), {
    status: "rejected",
    rejectReason: "Test rejection",
    reviewedAt: serverTimestamp()
  }));
  await assertSucceeds(setDoc(doc(adminDb, "catalog/main"), {
    plugins: [],
    apps: []
  }));
});

test("users cannot read another profile or write apps", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = dbFor(context);
    await setDoc(doc(db, "users/alice"), userDoc("alice"));
    await setDoc(doc(db, "users/bob"), userDoc("bob", { displayName: "Bob", email: "bob@example.com" }));
    await setDoc(doc(db, "apps/keyflaw"), { name: "Keyflaw" });
  });

  const aliceDb = dbFor(testEnv.authenticatedContext("alice"));
  await assertSucceeds(getDoc(doc(aliceDb, "users/alice")));
  await assertFails(getDoc(doc(aliceDb, "users/bob")));
  await assertSucceeds(getDoc(doc(aliceDb, "apps/keyflaw")));
  await assertFails(setDoc(doc(aliceDb, "apps/keyflaw"), { name: "Hijacked" }));
});

test("admin-only collections reject non-admin writes and owner manages admins", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = dbFor(context);
    await setDoc(doc(db, "users/alice"), userDoc("alice"));
    await setDoc(doc(db, "admins/root"), { active: true, role: "admin" });
    await setDoc(doc(db, "admins/owner1"), { active: true, role: "owner" });
  });

  const aliceDb = dbFor(testEnv.authenticatedContext("alice"));
  await assertFails(setDoc(doc(aliceDb, "admins/alice"), { active: true, role: "admin" }));
  await assertFails(updateDoc(doc(aliceDb, "users/alice"), {
    banned: true,
    lastSeen: serverTimestamp()
  }));

  const adminDb = dbFor(testEnv.authenticatedContext("root"));
  await assertSucceeds(updateDoc(doc(adminDb, "users/alice"), {
    banned: true
  }));
  await assertFails(setDoc(doc(adminDb, "admins/alice"), { active: true, role: "admin" }));

  const ownerDb = dbFor(testEnv.authenticatedContext("owner1"));
  await assertSucceeds(setDoc(doc(ownerDb, "admins/alice"), {
    active: true,
    role: "admin",
    email: "alice@example.com",
    displayName: "Alice",
    addedBy: "owner1",
    addedAt: serverTimestamp()
  }));
  await assertFails(setDoc(doc(ownerDb, "admins/bob"), { active: true, role: "owner" }));
  await assertFails(deleteDoc(doc(ownerDb, "admins/owner1")));
});

test("public can increment only download counters on approved content", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = dbFor(context);
    await setDoc(doc(db, "plugins/glow-suite"), pluginDoc({
      status: "approved",
      reviewedAt: new Date(),
      downloadCount: 1
    }));
    await setDoc(doc(db, "plugins/pending-suite"), pluginDoc({
      status: "pending",
      downloadCount: 1
    }));
    await setDoc(doc(db, "apps/keyflaw"), {
      name: "Keyflaw",
      downloadCount: 1
    });
  });

  const db = dbFor(testEnv.unauthenticatedContext());
  await assertSucceeds(updateDoc(doc(db, "plugins/glow-suite"), { downloadCount: 2 }));
  await assertFails(updateDoc(doc(db, "plugins/glow-suite"), { downloadCount: 3, name: "Renamed" }));
  await assertFails(updateDoc(doc(db, "plugins/pending-suite"), { downloadCount: 2 }));
  await assertSucceeds(updateDoc(doc(db, "apps/keyflaw"), { downloadCount: 2 }));
  await assertFails(updateDoc(doc(db, "apps/keyflaw"), { downloadCount: 3, name: "Renamed" }));
});
