/**
 * The provider app's message catalog.
 *
 * Same rule as the customer PWA (AGENTS.md §8): every user-facing string lives here, Arabic first,
 * French second, and the lookup THROWS on a missing key rather than rendering the key. An app that
 * silently shows `job.enroute` to a mechanic on a roadside is worse than one that crashes in
 * development with the key named.
 *
 * The wording is for a provider, not a customer: what this screen needs to say is where the next job
 * is, what they earned, and what they still owe the platform before they can be dispatched.
 */

import type { Locale } from "@roadhelp/shared";

/** Arabic first: the primary language of the product (AGENTS.md §8). */
export const DEFAULT_LOCALE: Locale = "ar";

export const MESSAGES: Record<Locale, Record<string, string>> = {
  ar: {
    "app.title": "مزوّد الخدمة",
    "common.loading": "جاري…",
    "common.retry": "عاود",
    "common.back": "رجوع",
    "common.cancel": "إلغاء",
    "common.confirm": "تأكيد",
    "common.offline": "ما كاينش نت، نحفظو و نبعثو منساح",
    "common.unknown": "ما نعرفوش",

    // ── the session ──────────────────────────────────────────────────────────────────────────────
    "auth.title": "الدخول",
    "auth.body": "رقم الهاتف هو الهوية، ما كاينش كلمة سر.",
    "auth.phone": "رقم الهاتف",
    "auth.sendCode": "أرسل الرمز",
    "auth.code": "رمز التحقق",
    "auth.verify": "تحقّق",
    "auth.codeWrong": "الرمز خطأ أو انتهت صلاحيتو.",
    "auth.sendFailed": "ما قدرناش نبعثو الرمز. عاود من بعد.",
    "auth.signOut": "خروج",

    // ── the four tabs ────────────────────────────────────────────────────────────────────────────
    "tab.status": "الحالة",
    "tab.offers": "العروض",
    "tab.job": "الخدمة",
    "tab.money": "الأرباح",
    "tab.waiting": "الانتظار",
    "tab.home": "الرئيسية",
    "tab.earnings": "الأرباح",
    "tab.account": "الحساب",

    // ── the home screen (provider redesign) ────────────────────────────────────────────────────────
    "home.onDutyTitle": "راك في الخدمة؟",
    "home.offDutyTitle": "راك غير متصل",
    "home.dutyHint": "كي تكون متصل، توصلك العروض القريبة. الثمن ثابت و ما يتفاوضش.",
    "status.offlineBanner": "ما كاينش نت — نستقبلو العروض كي يرجع",
    "status.notVerified": "وثائقك ما تمّت مراجعتها. كمّل اللي ناقص في الحساب.",
    "status.verifiedOnly": "ما تقدرش تكون متصل حتى تتحقق وثائقك.",
    "map.unavailable": "الخريطة تحتاج بلاطات محلية. شغّل pnpm device:prepare و عاود.",
    "offers.incoming": "طلب قريب منك",
    "offers.fixedPrice": "الثمن ثابت قبل ما تقبل، و ما يتغيّرش بعد.",
    "offers.accepting": "جاري القبول…",
    "failure.network": "ما كاينش نت. عاود كي يرجع.",
    "failure.expired": "العرض ما بقاش متاح: انتهى ولا خداه مزوّد آخر.",
    "failure.refused": "الخادم رفض العملية.",
    "failure.unauthorized": "الجلسة انتهت. عاود الدخول.",
    "failure.server": "الخادم عندو مشكل. عاود من بعد.",
    "failure.unknown": "ما قدرناش نكملو العملية.",
    "home.connect": "اتصل",
    "home.disconnect": "أوقف الاتصال",
    "job.connectorNote": "الخط واصل مباشر. الملاحة تعطيك الطريق الحقيقي.",
    "dev.title": "تشخيص (تطوير)",
    "dev.checkTitle": "فحص الاتصال",
    "dev.checkBody": "يفحص API، بلاطات الخريطة، و الخطوط من هذا الجهاز.",
    "dev.runCheck": "افحص",
    "dev.checking": "جاري الفحص…",
    "dev.service.api": "API",
    "dev.service.tiles": "البلاطات",
    "dev.service.glyphs": "الخطوط",
    "dev.ipHint": "إذا فشلت البلاطات: شغّل pnpm device:prepare و افتح 8083/8081 في جدار الحماية.",
    "dev.callsTitle": "آخر 30 نداء",
    "dev.clear": "امسح",
    "dev.callsEmpty": "ما كاين حتى نداء مسجّل.",
    "dev.network": "شبكة",
    "dev.privacy": "بلا رموز، بلا هواتف، بلا أجسام طلبات — الطريق فقط.",
    "job.status.LOADING": "قاعد يحمّل العربية",
    "job.status.CANCELLED": "تلغات",
    "job.stepShort.accepted": "قبلت",
    "job.stepShort.enRoute": "في الطريق",
    "job.stepShort.arrived": "وصلت",
    "job.stepShort.working": "نخدم",
    "job.stepShort.done": "كملت",
    "job.callUnavailable": "ما قدرناش نجيبو رقم الزبون. تأكد أنك حامل الخدمة.",
    "docs.reviewedByAdmin": "راجعتها الإدارة",
    "account.title": "الحساب",
    "waiting.aggregate": "الطلب الإجمالي، موش موقع مزوّد آخر",

    // The problem the driver reported and the vehicle they are in, as the API reports them: the same
    // enums `packages/shared` uses, and the same keys the customer PWA resolves. A provider reading
    // "FLAT_TYRE" is a label bug, not a translation.
    "problem.FLAT_TYRE": "عجلة مسطّحة",
    "problem.BATTERY_DEAD": "البطارية ماتت",
    "problem.OUT_OF_FUEL": "نقص البنزين",
    "problem.ACCIDENT": "حادث",
    "problem.ENGINE": "المحرك",
    "problem.LOCKED_OUT": "المفاتيح داخل",
    "problem.OTHER": "شيء آخر",
    "problem.UNKNOWN": "ما نعرفش",

    // What this provider does, which decides the tariff, the documents and the demand they wait
    // for. Read from the provider's own row, never chosen in the app.
    "providerClass.TOW_TRUCK": "عربة سحب",
    "providerClass.MOBILE_MECHANIC": "ميكانيكي متنقّل",
    "providerClass.VULCANISATEUR": "فولكانيساتور",
    "providerClass.FUEL_DELIVERY": "توصيل بنزين",
    "vehicle.MOTORBIKE": "موطو",
    "vehicle.CITADINE": "سيارة صغيرة",
    "vehicle.BERLINE": "سيارة كبيرة",
    "vehicle.SUV_4X4": "4×4",
    "vehicle.UTILITAIRE": "سيارة نفع",
    "vehicle.POIDS_LOURD": "شاحنة",

    // ── the provider's own status ────────────────────────────────────────────────────────────────
    // The request's own status, for the job screen. The machine's fourteen statuses, and the same
    // wording the customer PWA uses — a provider reading "EN_ROUTE" is a label bug, not a translation.
    "status.DRAFT": "مسودة",
    "status.PENDING_PRICING": "قاعد نحسبو الثمن",
    "status.AWAITING_CONFIRMATION": "نستنى تأكيد الزبون على الثمن",
    "status.SEARCHING": "قاعدين نلقلبو على ميكانيكي",
    "status.OFFERED": "عرضنا الطلب على ميكانيكي",
    "status.ACCEPTED": "ميكانيكي قبل الخدمة",
    "status.EN_ROUTE": "الميكانيكي في الطريق",
    "status.ARRIVED": "الميكانيكي وصل",
    "status.LOADING": "قاعد يحطّ العربية",
    "status.IN_PROGRESS": "الخدمة جارية",
    "status.DONE": "كملت الخدمة",
    "status.CANCELLED": "تلغات",
    "status.DISPUTED": "فيها نزاع، رانا نتيقنو",
    "status.RESOLVED": "تحلت",

    "status.pending": "التحقق ما تمّش",
    "status.pendingBody":
      "وثائقك ما تمّت مراجعتها. تقدر تكمّل اللي ناقص، و نبعثولك تنبيه أو ما يتمّ التحقق.",
    "status.verified": "متحقّق، تخدم",
    "status.suspended": "موقوف مؤقتاً",
    "status.suspendedBody": "الحساب موقوف. راجع الدعم، ما تقدرش تلقى عروض هاهو.",
    "status.online": "متصل",
    "status.offline": "غير متصل",
    "status.goOnline": "كن متصل",
    "status.goOffline": "قطع الاتصال",
    "status.onlineHint": "وصلت ما تلقى عروض.",
    "status.availabilityFailed": "ما قدرناش نبدّلو حالة الاتصال. عاود.",

    // ── the documents ────────────────────────────────────────────────────────────────────────────
    "docs.title": "الوثائق",
    "docs.missing": "ناقص",
    "docs.remainingCount": "{count} وثيقة ناقصة",
    "docs.satisfied": "مقبول",
    "docs.pending": "قيد المراجعة",
    "docs.rejected": "مرفوض",
    "docs.expiring": "ينتهي قريب",
    // The two expiry states are the API's own: a requirement that demands a date the document does
    // not carry, and a document whose date has passed. Both are gaps, and neither says "invalid".
    "docs.expiryMissing": "تاريخ الانتهاء ناقص",
    "docs.expired": "تاريخ الانتهاء فات",
    "docs.upload": "حمّل وثيقة",
    "docs.uploading": "جاري التحميل…",
    "docs.uploadDone": "تمّ الإرسال، قيد المراجعة",
    "docs.uploadFailed": "ما تمّش التحميل، عاود",
    "docs.noRequirements": "ما كاين حتى وثيقة مطلوبة هاهو",
    "docs.notValid":
      "المنصة تسجّل اللي راجعته الإدارة، ما تقولش اللي الرخصة صحيحة (docs/LEGAL-CHECKLIST.md §3).",
    "docs.storageUnavailable":
      "خدمة تخزين الوثائق ما هيش شغالة في هذه البيئة (MinIO). تكمّل الباقي، والتحميل يتمّ أو ما يركّب التطبيق.",

    // ── the offers ───────────────────────────────────────────────────────────────────────────────
    "offers.title": "العروض",
    "offers.empty": "ما كاينش عرض هاهو",
    "offers.emptyHint": "كن متصل و نبعثولك العروض القريبة منك.",
    "offers.price": "الثمن",
    "offers.distance": "المسافة",
    "offers.eta": "توصّل بعد",
    "offers.expiresIn": "ينتهي العرض بعد",
    "offers.expired": "انتهى الوقت",
    "offers.accept": "قبول",
    "offers.decline": "رفض",
    "offers.taken": "خداه ميكانيكي آخر",
    "offers.takenBody": "عرض واحد، ومزوّد واحد. اللي قبل أوّل هو اللي يخدم.",
    "offers.declineReason": "علاش رفضت؟",
    "offers.reason.TOO_FAR": "بعيد",
    "offers.reason.BUSY": "مشغول",
    "offers.reason.OTHER": "شيء آخر",

    // ── the job ──────────────────────────────────────────────────────────────────────────────────
    "job.title": "الخدمة",
    "job.none": "ما عندكش خدمة هاهو",
    "job.status": "الحالة",
    "job.status.ACCEPTED": "قبلت الخدمة",
    "job.status.EN_ROUTE": "في الطريق",
    "job.status.ARRIVED": "وصلت",
    "job.status.IN_PROGRESS": "الخدمة جارية",
    "job.status.DONE": "كملت",
    "job.next": "الخطوة التالية",
    "job.next.EN_ROUTE": "نطلعت للطريق",
    "job.next.ARRIVED": "وصلت",
    "job.next.LOADING": "حمّلت العربية",
    "job.next.IN_PROGRESS": "بديت الخدمة",
    "job.next.DONE": "كملت الخدمة",
    "job.release": "نطلق الخدمة",
    "job.releaseBody": "نلغي الخدمة و نرجعوها للبحث، ونبعثوها لمزوّد آخر.",
    "job.navigate": "افتح الملاحة",
    "job.navigateUnavailable": "ما كاينش تطبيق ملاحة على الجهاز",
    "job.customerPhone": "عيّط الزبون",
    "job.locationOff": "تتبّع الموقع موقوف",
    "job.locationHint": "التتبع يخدم وقت الخدمة، و ما يخزّنش المسار بعد ما تكمل.",
    "job.trackingNotificationTitle": "تتبّع موقعك في الخدمة",
    "job.trackingNotificationBody": "الزبون يشوف وين وصلت. التتبع يتوقّف كي تكمل الخدمة.",

    // ── the money ────────────────────────────────────────────────────────────────────────────────
    "money.title": "الأرباح",
    "money.month": "الشهر",
    "money.total": "المجموع",
    "money.jobs": "عدد الخدمات",
    "money.empty": "ما كاينش خدمة مكتملة هاذ الشهر",
    "money.emptyHint":
      "الأرباح تظهر هنا كي تكمّل أول خدمة. لوكان خدمت و ما بانش، عاود اسحب الشاشة.",
    "money.informational":
      "هاذا الرقم إعلامي: المنصة ما تاخذش عمولة و ما تدفعش، تحاسب روحك على الكاش.",
    "money.item.request": "طلب",
    "money.previous": "الشهر اللي فات",
    "money.current": "الشهر الحالي",

    // ── the waiting points ───────────────────────────────────────────────────────────────────────
    "waiting.title": "وين تستنى",
    "waiting.empty": "ما كاينش مكان فيها طلب كثيف هاذ الأسبوعين",
    "waiting.hint": "الطلب الإجمالي، موش موقع ميكانيكي آخر (docs/SECURITY.md §5).",
    "waiting.requests": "طلب",
    "waiting.navigate": "امشي لغادي",
  },
  fr: {
    "app.title": "Prestataire",
    "common.loading": "Chargement…",
    "common.retry": "Réessayer",
    "common.back": "Retour",
    "common.cancel": "Annuler",
    "common.confirm": "Confirmer",
    "common.offline": "Pas de réseau, l'action est gardée",
    "common.unknown": "inconnu",

    "auth.title": "Connexion",
    "auth.body": "Le numéro de téléphone est l'identité, pas de mot de passe.",
    "auth.phone": "Numéro de téléphone",
    "auth.sendCode": "Envoyer le code",
    "auth.code": "Code de vérification",
    "auth.verify": "Vérifier",
    "auth.codeWrong": "Code incorrect ou expiré.",
    "auth.sendFailed": "Envoi impossible. Réessayez.",
    "auth.signOut": "Déconnexion",

    "tab.status": "État",
    "tab.offers": "Offres",
    "tab.job": "Intervention",
    "tab.money": "Revenus",
    "tab.waiting": "Attente",
    "tab.home": "Accueil",
    "tab.earnings": "Gains",
    "tab.account": "Compte",

    "home.onDutyTitle": "Vous êtes en service ?",
    "home.offDutyTitle": "Vous êtes hors ligne",
    "home.dutyHint":
      "En ligne, vous recevez les offres proches. Le prix est fixe, sans négociation.",
    "status.offlineBanner": "Pas de réseau — les offres reviennent au retour",
    "status.notVerified": "Vos documents n'ont pas été étudiés. Complétez-les dans Compte.",
    "status.verifiedOnly": "Vous ne pouvez pas passer en ligne avant la vérification.",
    "map.unavailable":
      "La carte exige les tuiles locales. Lancez pnpm device:prepare puis réessayez.",
    "offers.incoming": "Une course près de vous",
    "offers.fixedPrice": "Le prix est fixé avant d'accepter et ne change pas.",
    "offers.accepting": "Acceptation…",
    "failure.network": "Pas de réseau. Réessayez quand il revient.",
    "failure.expired": "Offre plus disponible : expirée ou prise par un autre prestataire.",
    "failure.refused": "Le serveur a refusé l'action.",
    "failure.unauthorized": "Session expirée. Reconnectez-vous.",
    "failure.server": "Problème serveur. Réessayez plus tard.",
    "failure.unknown": "L'action n'a pas abouti.",
    "home.connect": "Se connecter",
    "home.disconnect": "Se déconnecter",
    "job.connectorNote": "Ligne directe. La navigation donne le vrai itinéraire.",
    "dev.title": "Diagnostic (dev)",
    "dev.checkTitle": "Vérification de connexion",
    "dev.checkBody": "Teste l'API, les tuiles et les glyphes depuis cet appareil.",
    "dev.runCheck": "Vérifier",
    "dev.checking": "Vérification…",
    "dev.service.api": "API",
    "dev.service.tiles": "Tuiles",
    "dev.service.glyphs": "Glyphes",
    "dev.ipHint":
      "Si les tuiles échouent : lancez pnpm device:prepare et ouvrez 8083/8081 dans le pare-feu.",
    "dev.callsTitle": "30 derniers appels",
    "dev.clear": "Effacer",
    "dev.callsEmpty": "Aucun appel enregistré.",
    "dev.network": "réseau",
    "dev.privacy": "Sans jetons, sans numéros, sans corps de requête — le chemin seulement.",
    "job.status.LOADING": "Chargement du véhicule",
    "job.status.CANCELLED": "Annulée",
    "job.stepShort.accepted": "Acceptée",
    "job.stepShort.enRoute": "En route",
    "job.stepShort.arrived": "Arrivé",
    "job.stepShort.working": "En cours",
    "job.stepShort.done": "Terminé",
    "job.callUnavailable": "Numéro du client indisponible. Vérifiez que vous tenez l'intervention.",
    "docs.reviewedByAdmin": "Étudié par un administrateur",
    "account.title": "Compte",
    "waiting.aggregate": "La demande agrégée, jamais la position d'un autre prestataire",

    "problem.FLAT_TYRE": "Pneu crevé",
    "problem.BATTERY_DEAD": "Batterie à plat",
    "problem.OUT_OF_FUEL": "Panne d'essence",
    "problem.ACCIDENT": "Accident",
    "problem.ENGINE": "Moteur",
    "problem.LOCKED_OUT": "Clés à l'intérieur",
    "problem.OTHER": "Autre chose",
    "problem.UNKNOWN": "Inconnu",

    "providerClass.TOW_TRUCK": "Dépanneuse",
    "providerClass.MOBILE_MECHANIC": "Mécanicien mobile",
    "providerClass.VULCANISATEUR": "Vulcanisateur",
    "providerClass.FUEL_DELIVERY": "Livraison de carburant",
    "vehicle.MOTORBIKE": "Moto",
    "vehicle.CITADINE": "Citadine",
    "vehicle.BERLINE": "Berline",
    "vehicle.SUV_4X4": "4×4",
    "vehicle.UTILITAIRE": "Utilitaire",
    "vehicle.POIDS_LOURD": "Poids lourd",

    "status.DRAFT": "Brouillon",
    "status.PENDING_PRICING": "Calcul du prix",
    "status.AWAITING_CONFIRMATION": "En attente de la confirmation du client",
    "status.SEARCHING": "Recherche d'un dépanneur",
    "status.OFFERED": "Proposition envoyée",
    "status.ACCEPTED": "Dépanneur assigné",
    "status.EN_ROUTE": "Le dépanneur est en route",
    "status.ARRIVED": "Le dépanneur est arrivé",
    "status.LOADING": "Chargement du véhicule",
    "status.IN_PROGRESS": "Intervention en cours",
    "status.DONE": "Intervention terminée",
    "status.CANCELLED": "Annulée",
    "status.DISPUTED": "En litige, nous vérifions",
    "status.RESOLVED": "Résolue",

    "status.pending": "En attente de vérification",
    "status.pendingBody":
      "Vos documents n'ont pas encore été étudiés. Vous pouvez compléter ce qui manque.",
    "status.verified": "Vérifié, en service",
    "status.suspended": "Suspendu",
    "status.suspendedBody":
      "Compte suspendu. Contactez le support : aucune offre ne vous parviendra.",
    "status.online": "En ligne",
    "status.offline": "Hors ligne",
    "status.goOnline": "Passer en ligne",
    "status.goOffline": "Se déconnecter",
    "status.onlineHint": "En ligne : vous recevez les offres à proximité.",
    "status.availabilityFailed": "Changement d'état impossible. Réessayez.",

    "docs.title": "Documents",
    "docs.missing": "Manquant",
    "docs.remainingCount": "{count} document(s) manquant(s)",
    "docs.satisfied": "Accepté",
    "docs.pending": "En cours d'étude",
    "docs.rejected": "Refusé",
    "docs.expiring": "Expire bientôt",
    "docs.expiryMissing": "Date d'expiration manquante",
    "docs.expired": "Date d'expiration dépassée",
    "docs.upload": "Déposer un document",
    "docs.uploading": "Envoi en cours…",
    "docs.uploadDone": "Envoyé, en cours d'étude",
    "docs.uploadFailed": "Envoi impossible, réessayez",
    "docs.noRequirements": "Aucun document exigé pour le moment",
    "docs.notValid":
      "La plateforme enregistre ce qu'un administrateur a étudié ; elle n'affirme pas qu'un permis est valide.",
    "docs.storageUnavailable":
      "Le stockage de documents n'est pas disponible dans cet environnement (MinIO). Le reste fonctionne; l'envoi échouera.",

    "offers.title": "Offres",
    "offers.empty": "Aucune offre",
    "offers.emptyHint": "Passez en ligne pour recevoir les offres à proximité.",
    "offers.price": "Le prix",
    "offers.distance": "La distance",
    "offers.eta": "Arrivée dans",
    "offers.expiresIn": "L'offre expire dans",
    "offers.expired": "Délai dépassé",
    "offers.accept": "Accepter",
    "offers.decline": "Refuser",
    "offers.taken": "Un autre prestataire l'a prise",
    "offers.takenBody": "Une offre, un prestataire : le premier à accepter sert.",
    "offers.declineReason": "Pourquoi refusez-vous ?",
    "offers.reason.TOO_FAR": "Trop loin",
    "offers.reason.BUSY": "Occupé",
    "offers.reason.OTHER": "Autre",

    "job.title": "Intervention",
    "job.none": "Aucune intervention en cours",
    "job.status": "État",
    "job.status.ACCEPTED": "Acceptée",
    "job.status.EN_ROUTE": "En route",
    "job.status.ARRIVED": "Arrivé",
    "job.status.IN_PROGRESS": "En cours",
    "job.status.DONE": "Terminée",
    "job.next": "Étape suivante",
    "job.next.EN_ROUTE": "Je pars",
    "job.next.ARRIVED": "Je suis arrivé",
    "job.next.LOADING": "J'ai chargé le véhicule",
    "job.next.IN_PROGRESS": "Je commence",
    "job.next.DONE": "Terminé",
    "job.release": "Libérer l'intervention",
    "job.releaseBody": "L'intervention est annulée et relancée pour un autre prestataire.",
    "job.navigate": "Ouvrir la navigation",
    "job.navigateUnavailable": "Aucune application de navigation sur cet appareil",
    "job.customerPhone": "Appeler le client",
    "job.locationOff": "Suivi de position à l'arrêt",
    "job.locationHint":
      "Le suivi fonctionne pendant l'intervention et ne conserve pas le trajet après.",
    "job.trackingNotificationTitle": "Suivi de position pendant l'intervention",
    "job.trackingNotificationBody":
      "Le client voit où vous êtes. Le suivi s'arrête avec l'intervention.",

    "money.title": "Revenus",
    "money.month": "Mois",
    "money.total": "Total",
    "money.jobs": "Interventions",
    "money.empty": "Aucune intervention terminée ce mois",
    "money.emptyHint":
      "Vos gains apparaissent ici après votre première intervention terminée. Si vous en avez terminé une, tirez la page vers le bas.",
    "money.informational":
      "Ce chiffre est informatif : la plateforme ne prend pas de commission et ne paie pas.",
    "money.item.request": "Demande",
    "money.previous": "Mois précédent",
    "money.current": "Mois en cours",

    "waiting.title": "Où attendre",
    "waiting.empty": "Aucune zone à demande forte ces deux semaines",
    "waiting.hint": "La demande agrégée, jamais la position d'un autre prestataire.",
    "waiting.requests": "demandes",
    "waiting.navigate": "Y aller",
  },
};

/** Translate a key. THROWS on a missing one, so a typo is a red test and not a blank screen. */
export function translate(
  locale: Locale,
  key: string,
  values: Readonly<Record<string, string>> = {},
): string {
  const template = MESSAGES[locale][key];
  if (template === undefined) {
    throw new Error(`missing message "${key}" for locale "${locale}"`);
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
}

export type Translator = (key: string, values?: Readonly<Record<string, string>>) => string;

export function translatorFor(locale: Locale): Translator {
  return (key, values) => translate(locale, key, values ?? {});
}
