/** Database-backed workers: one awaited timer chain, with per-job leases. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.DOCURAMA_WORKER === "off" ||
      process.env.NEXT_PHASE === "phase-production-build") return;
  const global = globalThis as unknown as { __docuramaWorker?: () => void };
  if (global.__docuramaWorker) return;
  const [{ processOutbox }, { retryFailedDeliveries }, { renewDueSubscriptions }, { maintainSealedPdfs }, { runReminderPass }, { runLifecyclePass }, { startWorkerLoop }] = await Promise.all([
    import("@/lib/mail"), import("@/lib/webhooks"), import("@/lib/billing"), import("@/lib/signed-pdf"), import("@/lib/reminders"), import("@/lib/lifecycle"), import("@/lib/worker-loop"),
  ]);
  if (global.__docuramaWorker) return;
  const tick = async () => {
    try {
      const mail = await processOutbox(20);
      if (mail.processed) console.log(`[worker] mail: ${mail.sent} sent, ${mail.deferred} deferred, ${mail.failed} failed`);
    } catch (error) { console.warn("[worker] mail pass failed", error); }
    try {
      const hooks = await retryFailedDeliveries(10);
      if (hooks.retried) console.log(`[worker] webhooks: ${hooks.retried} processed, ${hooks.recovered} delivered`);
    } catch (error) { console.warn("[worker] webhook pass failed", error); }
    try {
      const renewals = await renewDueSubscriptions(20);
      if (renewals.length) console.log(`[worker] billing: ${renewals.length} term renewals`);
    } catch (error) { console.warn("[worker] billing pass failed", error); }
    try {
      const reminders = await runReminderPass({ limit: 50 });
      if (reminders.reminded) console.log(`[worker] reminders: ${reminders.reminded} queued`);
    } catch (error) { console.warn("[worker] reminder pass failed", error); }
    try {
      const pdfs = await maintainSealedPdfs({ limit: 5 });
      if (pdfs.extended || pdfs.renewed) console.log(`[worker] signed PDFs: ${pdfs.extended} raised to a long-term level, ${pdfs.renewed} archive timestamps renewed`);
    } catch (error) { console.warn("[worker] signed PDF pass failed", error); }
    try {
      const life = await runLifecyclePass({ limit: 25 });
      const acted = Object.entries(life).filter(([, n]) => n > 0);
      if (acted.length) console.log(`[worker] lifecycle: ${acted.map(([k, n]) => `${k} ${n}`).join(", ")}`);
    } catch (error) { console.warn("[worker] lifecycle pass failed", error); }
    try {
      const promo = await (await import("@/lib/promo")).runPromoPass({ limit: 50 });
      if (promo.reminded || promo.ended) console.log(`[worker] coupons: ${promo.reminded} end-of-free-period reminders, ${promo.ended} ended`);
    } catch (error) { console.warn("[worker] coupon pass failed", error); }
    try {
      const referrals = await import("@/lib/referrals");
      const rewards = await referrals.runReferralPass({ limit: 50 });
      const wallet = await referrals.syncWalletToStripe({ limit: 20 });
      if (rewards.rewarded || rewards.skipped || wallet.synced) console.log(`[worker] referrals: ${rewards.rewarded} rewarded, ${rewards.skipped} closed without reward, ${wallet.synced} credits sent to Stripe`);
    } catch (error) { console.warn("[worker] referral pass failed", error); }
  };
  global.__docuramaWorker = startWorkerLoop(tick, { initialDelayMs: 5_000, intervalMs: 30_000,
    onError: (error) => console.warn("[worker] pass failed", error) });
  process.once("SIGTERM", global.__docuramaWorker);
  process.once("SIGINT", global.__docuramaWorker);
  console.log("[worker] background worker started (mail + webhook retries + subscription renewals + reminders + signed PDF upkeep + data lifecycle + coupon reminders + referral credit)");
}
