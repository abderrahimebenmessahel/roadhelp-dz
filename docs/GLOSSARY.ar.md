# قاموس المصطلحات — Glossaire

One term per concept, in Modern Standard Arabic and French. Every screen in `apps/mobile-provider` uses
the Arabic column; later apps (customer PWA, admin) reuse this file instead of inventing a second
vocabulary. French is the second column, not a translation of the Arabic: both are product language.

**Rule: no Algerian Darija in user-facing strings.** The words below are the only accepted forms.
The banned list at the end is what the provider app used before this file existed.

## 1. People and roles

| Concept                             | العربية (MSA) | Français       | Not this     |
| ----------------------------------- | ------------- | -------------- | ------------ |
| The person requesting help          | العميل        | Client         | الزبون       |
| The person or company doing the job | المزوّد       | Prestataire    | صاحب السيارة |
| The person driving the tow truck    | السائق        | Chauffeur      | الشوفور      |
| Platform administrator              | الإدارة       | Administration | الأدمين      |

## 2. The work

| Concept                                       | العربية (MSA)       | Français                      | Meaning / note                           |
| --------------------------------------------- | ------------------- | ----------------------------- | ---------------------------------------- |
| A customer's assistance request               | الطلب               | Demande                       | The object that is priced and dispatched |
| A request offered to one provider             | العرض               | Offre                         | Has a deadline (`expiresAt`)             |
| An accepted request the provider is executing | المهمة              | Intervention                  | What the job screen shows                |
| A completed job in the history                | الرحلة              | Trajet                        | The trips tab's row                      |
| Answer an offer with a proposal               | تقديم عرض           | Proposer un prix              | Not an acceptance (ADR-0017)             |
| Decline an offer                              | رفض                 | Refuser                       | A normal answer, not a punishment        |
| Release an accepted job                       | إلغاء المهمة        | Annuler l'intervention        | Returns it to dispatch                   |
| Arrive at the customer                        | الوصول              | Arrivée                       |                                          |
| Load the vehicle onto the tow truck           | تحميل المركبة       | Chargement du véhicule        | The driver alone confirms                |
| Start the service                             | بدء الخدمة          | Commencer l'intervention      |                                          |
| Finish the service                            | إنهاء الخدمة        | Terminer l'intervention       |                                          |
| On duty, receiving offers                     | في الخدمة           | En service                    | Green dot                                |
| Off duty                                      | خارج الخدمة         | Hors service                  | Red dot                                  |
| Go on duty / off duty                         | اتصل / أوقف الاتصال | Se connecter / Se déconnecter | The power control's action               |

| The price the tariff engine computed before dispatch | السعر المرجعي | Prix de référence | Frozen; never recomputed. Not the final amount |
| A driver's whole-dinar answer to an offer | عرض السعر | Proposition de prix | `ACCEPT_REFERENCE` or a price inside the band |
| The allowed range around the reference | نطاق العرض | Bande de proposition | Percentage of the reference, clamped by the tariff floor/cap |
| Accept the reference price | قبول السعر المرجعي | Accepter le prix de référence | Creates a proposal; does not win the job |
| Withdraw a proposal | سحب العرض | Retirer la proposition | Allowed until the customer selects |
| Choose a driver's proposal | اختيار العرض | Choisir la proposition | Only the customer; exactly one wins |
| The price after selection | السعر المتفق عليه | Prix convenu | Immutable; used for earnings and disputes |
| A customer's maximum price | الحد الأقصى للميزانية | Budget maximum | If a proposal fits, the soonest arrival is selected |
| Average of drivers' explicit prices | متوسط أسعار السائقين | Moyenne des prix des chauffeurs | Aggregate only; shown as — below the sample floor |
| A proposal was not chosen | لم يختر العميل عرضك | Proposition non retenue | A result, not a failure |
| Waiting for the customer's choice | بانتظار اختيار العميل | En attente du choix du client | The provider is still holding the job |

## 3. Money (informational — the platform takes no commission)

| Concept                     | العربية (MSA)        | Français                 | Note                                                   |
| --------------------------- | -------------------- | ------------------------ | ------------------------------------------------------ |
| The price                   | السعر                | Prix                     | Fixed before acceptance                                |
| Earnings                    | الأرباح              | Revenus                  | Never a balance or a payout                            |
| The customer's frozen quote | السعر المثبّت        | Prix figé                | ADR-0010; the provider sees the same number            |
| Base fare                   | الأجرة الأساسية      | Tarif de base            |                                                        |
| Distance fare               | أجرة المسافة         | Tarif kilométrique       | Per billable km                                        |
| Billable kilometres         | الكيلومترات المحتسبة | Kilomètres facturés      | `ceil(distance / 1000)`; 2.5 km and 2.9 km both bill 3 |
| Night surcharge             | رسوم ليلية           | Majoration de nuit       |                                                        |
| Remote-area surcharge       | رسوم المنطقة النائية | Majoration zone éloignée |                                                        |
| Minimum fare                | الحد الأدنى للأجرة   | Tarif minimum            |                                                        |
| Price cap                   | الحد الأقصى للسعر    | Plafond de prix          |                                                        |
| The breakdown               | تفصيل السعر          | Détail du prix           | Base + distance + surcharges, from the server          |

## 4. Navigation and location

| Concept                     | العربية (MSA)       | Français                           | Note                          |
| --------------------------- | ------------------- | ---------------------------------- | ----------------------------- |
| The route                   | المسار              | Itinéraire                         | OSRM geometry                 |
| The leg to the customer     | المسافة إلى العميل  | Trajet vers le client              | Drawn green                   |
| The leg to the destination  | مسافة الرحلة        | Trajet vers la destination         | Drawn ink                     |
| Pickup point                | نقطة الالتقاط       | Point de prise en charge           |                               |
| Destination                 | الوجهة              | Destination                        | Null for on-site services     |
| Next manoeuvre              | المناورة القادمة    | Prochaine manœuvre                 | Banner + voice                |
| Off route                   | خارج المسار         | Hors itinéraire                    | > 50 m for 5 s                |
| Re-routing                  | إعادة حساب المسار   | Recalcul de l'itinéraire           | Throttled                     |
| Remaining distance          | المتبقي             | Distance restante                  |                               |
| ETA                         | الوصول بعد          | Arrivée dans                       | Whole minutes                 |
| Manual arrival confirmation | تأكيد الوصول يدوياً | Confirmation manuelle de l'arrivée | Larger server radius, audited |

## 5. The status screen

| Concept           | العربية (MSA) | Français           | Note                              |
| ----------------- | ------------- | ------------------ | --------------------------------- |
| Status tab        | الحالة        | État               | Bottom bar                        |
| Trips tab         | الرحلات       | Trajets            |                                   |
| Earnings tab      | الأرباح       | Revenus            |                                   |
| Account tab       | الحساب        | Compte             |                                   |
| Notifications     | الإشعارات     | Notifications      | Derived by the server, not stored |
| Action required   | إجراء مطلوب   | Action requise     | The permissions card              |
| Acceptance rate   | نسبة القبول   | Taux d'acceptation | Last 100 answered offers          |
| Cancellation rate | نسبة الإلغاء  | Taux d'annulation  | Last 100 won jobs                 |
| Not enough data   | —             | —                  | Shown as an em dash, never 0 %    |

## 6. Banned Darija → MSA

These appeared in the provider app and must not come back. The list is checked in review; a string
containing one of them is a defect, not a style preference.

| Banned             | Use             |
| ------------------ | --------------- |
| راك                | أنت             |
| كي (as "is doing") | يقوم / يجري     |
| ما يتفاوضش         | السعر ثابت      |
| خداه               | تم أخذه         |
| نطلعت              | صعدت / بدأت     |
| نخدم               | أعمل            |
| واش                | هل              |
| بزاف               | كثيراً          |
| درك                | الآن            |
| كيفاش              | كيف             |
| علاش               | لماذا           |
| تاع / ديال         | الـ (إضافة)     |
| مشي                | ليس             |
| قاع                | الجميع / تماماً |

## 7. Formatting rules that travel with the words

- Prices: `2 184 دج` / `2 184 DA` — whole dinars, space grouping, local label (`api/format.ts`).
- Distances: `450 م` / `450 m`, `3,1 كم` / `3,1 km` — comma decimal, one decimal above 1 km.
- Times: `4 د` / `4 min`; clock times are `HH:MM` with Latin digits.
- Percentages: `80٪` / `80 %`; a rate below the sample floor is `—`.
- Phone numbers: `+213` format, never local leading zero.
- Arabic is RTL; French is LTR. Layout direction follows the locale, not the platform default.
