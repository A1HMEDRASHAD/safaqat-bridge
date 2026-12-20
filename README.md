# جسر صفقات كتابية (safaqat-bridge) — v3.15 (محلي / غير منشور)

> **حالة الإصدار:** v3.15 (المرحلة 5) **محلي فقط — غير منشور على Cloudflare أو Firebase** بانتظار المراجعة والإذن بالنشر.
> نشر مسودة `firestore.rules.draft` ينتظر تفعيل أحمد شخصياً للتحقق بخطوتين (2FA) لحساب الدار، وإتمام ترحيل `authors_private` ونقطة معاينة الكوبونات الخادمية قبل التبديل.

Cloudflare Worker + R2 + Firebase Auth (RS256). لا أسرار في الكود؛ الأسرار
تُضبط في بيئة Worker فقط (انظر «التهيئة المطلوبة»).

### ملخص التطورات منذ v3.13
- **v3.14:** R2 أولاً دائماً للكتالوج وفهرس القارئ والاقتباسات والإصدارات + قاطع حصة Firestore (429) + ترحيل `ebookKey`/`authorEmail` إلى `books_private` بحساب الخدمة فقط.
- **v3.15 (المرحلة 5 — محلي/غير منشور):**
  - **الأمان (5A):** حظر رفع HTML/JS/XML والملفات المتنكرة في `public/apk` مع `CSP: sandbox; default-src 'none'` و`Content-Disposition: attachment`، حجب `updatedBy`/`lastBackup.by`/`note` الداخلية عن الردود العامة، رفض `qty` غير الصحيح (`NaN`/0/سالب/عشري)، منع تجاوز حد `/ai/chat` بتدوير `sessionId`، منع تخزين JWT الخام في `safaqat_session` عند غياب R2، دعم `FIREBASE_SERVICE_ACCOUNT_JSON` في `saConfigured` لـ PayPal، تعميم فحص تغيّر الإجمالي على جميع العملات (لا EGP فقط)، تضييق `Access-Control-Allow-Credentials` وإتاحة `Idempotency-Key`، وحماية `private/subscriptions` و`private/subscription-cache`.
  - **الاستقرار والسباقات (5B):** `hasEbook: false` في `CATALOG_SEED`، إبطال وتحديث كاش `books.json` عند تطبيق/التراجع عن العملة، إزالة تكرار `gemini-flash-lite-latest`، معاملات ذرية (`firestoreRunTransaction`) لمنع سباقات `maxUses` للكوبون وخصم المخزون (overselling) والتجربة المجانية المتعددة وتمديد PayPal المزدوج، قفل `sending` بـ TTL (5 دقائق) لـ FCM والتحديثات، بث مباشر اختياري وفحص `Content-Length` في `POST /upload`، استدعاء `noteFirestoreStatus` في دوال الكتابة والمعاملات، وحدود LRU لجميع الـ `Map` الداخلية.
  - **القواعد (5C):** تقوية `firestore.rules.draft` فقط (لا نشر) — إغلاق تداخل `match /{sub=**}` تحت `users/{uid}` مع `notifications`/`devices`، تقييد `audit_logs` بالموظفين وهوية المرسل، مواءمة `accessories.published && active`، تقييد `userId == auth.uid` في `reviews`/`comments`/`support_tickets` (+ `messages`)، إغلاق تعداد `coupons`، إضافة `authors_private` وخطة ترحيل `linkedEmail` دون كسر شارات `isVerified`، ومواءمة `settings.shipping_view`/`settings.shipping` مع توافق `shipping.*`.
  - **طبقة التوسع المجانية (5D):** `caches.default` + `ETag`/`304`/`stale-while-revalidate` مع عزل CORS وإبطال عند الكتابة لنقاط القراءة العامة و`/health`، مدخل كاش موحّد لـ `/app/update` و`/config/app`، إزالة `fresh=true` القسري حيث يضر، `singleFlight`، وحدود معدل على النقاط العامة.
  - **تطبيق SAAD:** إشعارات التطبيق محصورة في `app.notify` فقط (الكنترول والجسر)، وعناوين الجسر موحّدة على `https://api.safaqatkitabiya.com`.

### خطة التوسع المستقبلية المؤجلة (خدمات Cloudflare مدفوعة — غير مفعّلة)
لم تُعدَّل `wrangler.toml` لتفعيل أي خدمة مدفوعة؛ عند بلوغ ذروات حركة كبرى لاحقاً تُدرس إضافة: **KV** (كاش موزّع عالمياً)، **Durable Objects** (أقفال ذرية وحدود معدل وقاطع دائرة موزع)، **Queues** (إشعارات جماعية وتطبيق العملة وتنظيف الأيتام على دفعات)، **Cron Triggers** (تحديث دوري لكاش R2)، و**Rate Limiting** الأصلي من Cloudflare.

## نقاط النهاية

### عامة / فهرسة
- `GET /health` — جاهزية، وهل مزودا بريد الفواتير/الإشعارات وواتساب ورابط الفاتورة الموقّع مهيأة (بلا قيم أسرار).
- `GET /sitemap.xml` — خريطة ديناميكية: كل الكتب المنشورة والمؤلفين بروابط
  متجر حقيقية (`?p=book&id=` / `?p=author&id=`) + التعاقدات المنشورة +
  العروض والمكتبة والفعاليات والتطبيق والفئات والفروع والباكجات النشطة +
  صفحات ثابتة، مع `lastmod` حقيقي. عند حصة Firestore تخدم من كاش
  الكتالوج/البذرة وتُحذف الباكجات فقط دون أن تنكسر الخريطة.
- `GET /robots.txt` — يمنع مسارات الإدارة/القراءة/الإيصالات/الفواتير.
- `GET /catalog/books.json` — كتالوج خفيف كامل للبحث (حقول بيضاء فقط:
  بلا `ebookKey` ولا بريد مؤلف).
- `GET /contracts` — التعاقدات **المنشورة فقط** بحقول بيضاء (المسودات محجوبة).
- `GET /seo/book/:id` `/seo/author/:id` `/seo/contract/:id` — صفحة قابلة
  للزحف: canonical + OpenGraph + JSON-LD (Book/Offer، Person، NewsArticle)،
  وغير المنشور 404 مع `noindex`. عند فشل جلب الوثيقة (حصة Firestore)
  ترجع صفحة الكتاب/المؤلف لكاش الكتالوج المنشور (ثم البذرة) بدل 404.
  غياب `paperStock` لا يعني نفاداً؛ النفاد عند صفر صريح فقط.
- `GET /bundle/:id` — باكج مخزن نشط من Firestore `bundles`
  (`active`/`status: active|published`، غير النشط 404): معاينة خادمية
  OG/Twitter/canonical + JSON-LD `Product`+`Offer` بسعر الوثيقة (أو خصمها
  المعلن، أو مجموع كتبها) EGP وتوفر صادق، وقائمة كتب، ورابط متجر
  `?p=bundle&id=:id`.
- `GET /bundle/auto/:ids` — باكج تلقائي من 2–6 كتب منشورة مفصولة بنقطة أو
  فاصلة (`b1.b2` أو `b1,b2`): السعر مجموع `paperPrice` الحقيقي، ورابط
  متجر `?p=bundle&ids=b1,b2`، وcanonical بصيغة النقطة. معرّف مفقود/مسودة
  404، وعدد خارج 2–6 يعيد 400.
- `GET /share/bundle-image/:ids.svg` — صورة مشاركة مركبة SVG ‏1200×630
  بهوية الدار (كريمي/حبر/أحمر) وأغلفة الكتب وسعر المجموع؛ هي `og:image`
  الأولى لصفحات الباكج، وتليها صورة الباكج/الأغلفة الحقيقية احتياطاً لأن
  بعض المنصات لا تعرض SVG في المعاينة.
- `GET /seo/home` `/seo/offers` `/seo/catalog` `/seo/events` `/seo/app` و
  `GET /category/:id` `/branch/:id` (المعرّف أو slug الاسم) — صفحات معاينة
  من الكتالوج الحقيقي: OG/Twitter/canonical وJSON-LD مناسب
  (WebSite/CollectionPage+ItemList/SoftwareApplication). العروض = كتب
  مخفضة فعلياً + باكجات نشطة، والفعاليات = `events` المنشورة + التعاقدات
  المنشورة.
- `GET /features` — مفاتيح الميزات العامة. الشراء كضيف ملغي دائماً.

### خلاصات الكتالوج ومعاينة المشاركة
على نطاق الجسر (`https://api.safaqatkitabiya.com`):
- `GET /feeds/google.xml` — Google Merchant (RSS ‏`g:`).
- `GET /feeds/youtube.xml` — YouTube Shopping (صيغة Merchant نفسها).
- `GET /feeds/meta.csv` — Meta Commerce Catalog (CSV).
- `GET /feeds/tiktok.csv` — TikTok Shop (CSV بعمود `sku_id`).
الخلاصات من الكتالوج المنشور فقط وبسعر ورقي موجب، والتوفر صادق كما أعلاه،
وصورة المعاينة الافتراضية بديل عند غياب غلاف. روابط معاينة للمشاركة:
`/book/:id` و`/author/:id` و`/bundle/:id` و`/bundle/auto/:ids` وصفحات
`/seo/*` أعلاه. `GET /settings/preview` يقرأ صورة/عنوان OG الافتراضية،
و`POST /settings/preview` للمطور فقط (تُحفظ في R2 الخاص).
**الخلاصة وحدها لا تعني اعتماد أي منصة** — ما يحتاج اعتماداً خارجياً:
- Google Merchant Center: حساب + توثيق النطاق والمطالبة به، وسياسات
  شحن/إرجاع وضرائب مضبوطة داخل Merchant Center ومتوافقة مع صفحات المتجر،
  ثم مراجعة الحساب والمنتجات من Google.
- Meta Commerce Manager: كتالوج + توثيق نطاق + سياسات شحن/إرجاع، ومراجعة
  Meta قبل ظهور المنتجات في Shops.
- TikTok Shop: حساب بائع مؤهل في بلد مدعوم ومراجعة TikTok؛ وYouTube
  Shopping: أهلية القناة وربط Merchant Center معتمد.
- الشحن في الخلاصات: `g:shipping` (Google/YouTube) وعمود `shipping`
  بصيغة Meta يظهران فقط إن عيّنت الإدارة منطقة افتراضية مضبوطة ومفعلة
  (`defaultZoneId`)؛ بلا ذلك لا سعر شحن مختلق في أي خلاصة. الضريبة
  والإرجاع يُضبطان على مستوى حساب كل منصة. صفحات المتجر الحية المؤكدة:
  `/privacy` و`/delete-account` فقط؛ لا صفحات شحن/إرجاع/شروط حية بعد
  (404)، فلا تُربط في الخلاصات ولا تُدّعى، وإنشاؤها عمل متجر خارج الجسر.
  ولا يُدّعى لأي منصة اعتماد أو أهلية قبل صدورها منها فعلاً.

### شراء بحساب موثّق فقط (لا ضيف)
- `POST /orders/create` — `{items:[{bookId,qty,type?}], couponCode?, customer:{name,phone,address}}`
  (`type`: `book` افتراضياً أو `bundle` أو `accessory`).
  السعر من `paperPrice`/`bundlePrice`/`price` والمخزون والخصم والشحن
  خادمياً؛ أي سعر/إجمالي/خصم/شحن من العميل يُتجاهل. الشحن من مناطق
  الشحن الخادمية أدناه عند إرسال `shippingAddress:{country,region,city}`
  (أو حقولها داخل `customer`)، ويدخل إجمالي الطلب والفاتورة وPayPal
  (الإجمالي الخادمي، وتفصيل `breakdown.shipping` عند تطابق العملتين). الكوبون واحد فقط لكل طلب
  (إرسال أكثر من رمز يُرفض `COUPON_STACKING_NOT_ALLOWED`)، ويدعم:
  نسبة/مبلغ، حداً أدنى، سقف خصم `maxDiscount`، بداية `startsAt` وانتهاء
  `expiresAt`، حداً إجمالياً `maxUses`، حداً لكل عميل `perCustomerLimit`
  (الافتراضي 1، و0 = بلا حد لكل عميل)، ونطاقاً: عام/كتب محددة
  `targetBookIds`/فئات `categoryIds`/فروع `branchIds`/باقات. الاستهلاك
  ذرّي بمعاملة Firestore: خانة `coupon_redemptions` حتمية لكل استخدام
  مسموح بسجل غني (عميل/طلب/خصم/وقت) وزيادة ذرية ل`usedCount`.
  يدعم `Idempotency-Key` (إعادة الإرسال ترجع الطلب نفسه بلا استهلاك ثانٍ).
  يُصدر فاتورة PDF آلياً ما لم `sendInvoice:false`.
- `POST /subscriptions/order` — `{packageId, couponCode?, targetEmail?, ...}`؛
  السعر والمدة من وثيقة الباقة، ومدة/سعر غير موجبين يُرفضان (لا اشتراك
  دائم بصفر)، والشحن 0 صراحة.
- `POST /subscriptions/trial` — `{packageId}`؛ مدة التجربة من وثيقة الباقة
  خادمياً وإجمالي 0. و`POST /subscriptions/cancel-auto-renew` — طلب إلغاء
  تجديد من وثيقة اشتراك العميل نفسه. لا كتابة طلبات مباشرة من المتصفح.
  `paymentMode:"paypal"` في الطلب/الاشتراك يجعل الحالة `pending_payment`
  ويُرفض 403 ما دام مفتاح الدفع الإلكتروني مطفأً؛ الافتراضي دفع عند
  الاستلام (`whatsapp_cod`) خلف مفتاح `payments.cod` المفعّل افتراضياً.

### مناطق الشحن الخادمية (v3.13)
مصدر الحقيقة `private/settings/shipping.json` في R2 الخاص بالجسر
(كنمط الميزات/العملة)، و`settings/shipping` في Firestore نسخة مزامنة
فقط عند توفر حساب خدمة أو قاعدة تسمح للمصرح. البذرة الافتراضية:
**كل محافظات مصر الـ27 ومدنها/مراكزها الرئيسة، وكل الدول العربية
الـ22 ومناطقها/محافظاتها** (الجزائر 58 ولاية مثلاً) — كلها
`configured:false, enabled:false, price:0` صراحة حتى تُدخل الإدارة
الأسعار؛ الصفر غير المضبوط لا يعني مجانياً أبداً، والمجاني قرار صريح
(`configured:true + enabled:true + price:0`). نموذج المنطقة:
`id,name,country,region,governorate?,city,price,freeAbove(null),perItem,
perKg,etaDaysMin,etaDaysMax,enabled,blocked,configured,priority,note`
بعملة المتجر الأساسية. `perItem` لكل قطعة إضافية بعد الأولى، و`perKg`
لكل كغ من وزن الكتالوج المسجل (`weightKg`) — غياب الوزن مع `perKg`
يرفض التسعيرة صراحة، و`freeAbove` مجاني عند بلوغ المجموع بعد الخصم.
المطابقة أدق منطقة: مدينة > محافظة/منطقة > بلد > عام، ثم `priority`
الأعلى؛ المنطقة الممنوعة الأخص تحجب، وغير المضبوطة تسقط للأوسع
المضبوطة إن وجدت. مفاتيح إخفاء: `store.shipping_zones` (عام/إنفاذ)
و`kontrol.shipping_zones` (قسم الكنترول)، مفعّلان افتراضياً.
- `GET /shipping/config` — عام: المفعّل المضبوط غير الممنوع فقط + حالة
  وملخص بذرة؛ فارغ صراحة قبل إدخال أي سعر.
- `POST /shipping/quote` — `{country,region,city,items:[{id,qty,type?}]}`
  يحسب خادمياً من الكتالوج (مجموع/شحن/وزن العميل يُتجاهل)؛ لا منطقة أو
  ممنوعة أو غير مضبوطة = 422 برسالة عربية واضحة وكود مميز.
- `GET /admin/shipping?q=&country=&region=&configured=&enabled=&blocked=&page=&pageSize=`
  بحث/فلترة/ترقيم (مطور/إدارة/`settings.shipping_view`).
- `PUT /admin/shipping` — استبدال كامل `{zones:[...],requireZone,defaultZoneId}`
  أو إعدادات فقط `{requireZone,defaultZoneId}` (مطور/إدارة/`settings.shipping`)،
  بسجل تدقيق `settings.shipping.update`.
- `POST /admin/shipping/bulk` — تحرير جماعي: `{ids:[...]}` أو
  `{filter:{q,country,region,configured,enabled,blocked}}` مع
  `{patch:{price,freeAbove,perItem,perKg,etaDaysMin,etaDaysMax,enabled,blocked,priority,note}}`
  أو نسخ سعر `{copyFromId}` (منطقة مضبوطة)؛ إدخال سعر يضبط `configured`
  والتفعيل لا يحدث إلا صراحة. سجل تدقيق `settings.shipping.bulk`.
- `POST /admin/shipping/test` — اختبار عنوان: المطابقة ومرشحوها والتسعيرة.
إنفاذ الطلب: عند إرسال عنوان شحن أو `requireZone:true` أو وجود منطقة
مضبوطة مفعلة واحدة على الأقل يُرفض الطلب الورقي بلا منطقة صالحة
(422 عربي)؛ قبل ذلك يبقى الرسم الثابت القديم (إدارة العملة، ثم
`SHIPPING_FLAT_EGP` ابتدائياً) موسوماً `shippingStatus: legacy_flat|
unconfigured_zero` حتى لا ينقطع البيع أثناء إدخال الأسعار. الطلب يحفظ
`shippingZone` لقطة و`shippingAddress`، والفاتورة تعرض الشحن والمنطقة،
ومعاينة المنتج/الباكج تحمل `shippingDetails` فقط لمنطقة افتراضية مضبوطة.

### إدارة عملة المتجر الكاملة (2026-12-16)
مصدر الحقيقة الواحد خادمياً: `private/settings/currency.json` في R2 الخاص
بالجسر (`settings/currency` في Firestore نسخة مزامنة فقط، ورمز
`settings/public.currency` يُزامَن منه). عملة المتجر الأساسية تُغيَّر
مباشرة من الكنترول (الإعدادات ← إدارة عملة المتجر، أو استوديو المطور ←
الدفع) للمطور/الإدارة أو `settings.currency`، والتطبيق الجماعي والتراجع
يحتاجان `settings.currency_apply`. عملة كل وسيلة: عند الاستلام والتحويل
البنكي بعملة المتجر دائماً، وPayPal بعملة مدعومة عنده (USD افتراضياً؛ EGP
ليست عملة معاملة) بسعر تحويل قابل للتحرير مع مصدره وتاريخه — معنى السعر:
1 وحدة تحصيل = `rate` وحدة من عملة المتجر.
- `GET /currency` و`currency` داخل `GET /features` و`/catalog/books.json`
  (بلا كاش للعملة): انعكاس فوري في المتجر والخلاصات ومعاينات SEO والباكجات.
- `GET /admin/currency` — الإعداد الحالي + `canApply`.
- `POST /admin/currency/preview` — معاينة بلا أي كتابة: عينة فروقات
  وإجماليات وعدد متأثر لكل نطاق، وهاش معاينة. التطبيق الجماعي اختياري
  على الكتب والاشتراكات والباكجات والإكسسوارات والكوبونات بسعر تحويل
  (وحدات العملة الحالية مقابل وحدة من الجديدة) بمصدر وتاريخ وتقريب
  ذكي/دقيق/صحيح/5/10؛ لا سعر موجب يصبح صفراً أو سالباً، و`oldPrice`
  يبقى أكبر من السعر ومتناسباً.
- `POST /admin/currency/apply` — تأكيد صريح + هاش المعاينة نفسه (بيانات
  تغيرت بعد المعاينة = 409 وإعادة معاينة). نسخة احتياطية في R2 قبل أي
  كتابة، وتراجع فوري عند فشل جزئي، وسجل تدقيق `currency.apply_bulk` /
  `currency.update`.
- `POST /admin/currency/rollback` — تراجع بضغطة من النسخة الاحتياطية
  (أسعار + عملة)، مدقّق `currency.rollback`.
- الطلبات/الفواتير القديمة لا تُمس أبداً: كل طلب يخزن `currency` ولقطة
  `fxSnapshot` (سعر/مصدر/تاريخ لحظة إنشائه) فيُدفع القديم بسعره المحفوظ.
- الكوبونات (الآمن الموثق): التطبيق الجماعي يحوّل المبلغ الثابت والحد
  الأدنى والسقف ويوسمها بالعملة الجديدة (النسبة لا تُحوّل)؛ تغيير العملة
  بلا تطبيق جماعي يُبقي مبالغها ويوسمها بعملتها القديمة ويحجبها الجسر
  (`COUPON_CURRENCY_MISMATCH`) عن طلبات العملة الجديدة.

### اشتراك وأجهزة: تسليم كامل خادمياً بحد فعلي (v3.12، أصلها v3.8 المحلية)
- `GET/HEAD /read?bookId=` (و`/stream` و`/reader`) — الكامل للإدارة/مؤلف
  الكتاب أو كتاب مجاني أو **اشتراك نشط + جهاز مسجل ضمن الحد**؛ اشتراك
  منتهٍ/موقوف/بتاريخ فاسد/لغير صاحب الحساب لا يسلّم كاملاً (تاريخ فارغ =
  مفتوح بقرار كنترول صريح). `preview=1` معاينة مقتطعة فعلياً ولا تستهلك
  مقعداً. `download=1` تنزيل بنفس البوابة واسم ملف من `bookId` فقط.
  الجهاز بـ`X-Device-Id` (أو `?deviceId=`): غيابه للمشترك 400
  `DEVICE_ID_REQUIRED`، وجهاز جديد فوق الحد 403 `DEVICE_LIMIT_REACHED`
  مع قائمة الأجهزة، وجهاز جديد ضمن الحد يُسجل تلقائياً عند القراءة.
- الحد من `subscriptions/{email}.maxDevices` (يُكتب عند التفعيل من
  الباقة/الطلب أو يدوياً في الكنترول) ثم `packages/{id}.maxDevices` ثم
  إعداد الكنترول `settings/runtime.defaultMaxDevices` ثم 5؛ قيم خارج
  1–20 تُتجاهل. تخفيض الحد لا يطرد أجهزة مسجلة، لكنه يمنع أي جديد حتى
  يخرج/يُلغى جهاز.
- `POST /devices/register` `{deviceId, name?, platform?, appVersion?}` —
  للمشترك النشط (الإدارة بلا حد باقة)؛ فوق الحد 403 كما أعلاه، وإعادة
  تسجيل القائم تحدّث آخر ظهور بلا مقعد جديد.
- `GET /devices` — أجهزة الحساب + `maxDevices` + `limitSource`
  (`subscription|package|kontrol_runtime|default`) + حالة الاشتراك.
- `POST /devices/logout` أو `/devices/revoke` `{deviceId}` و
  `DELETE /devices/:deviceId` — خروج/إلغاء يحرر مقعداً فوراً.
- السجل `subscription_devices/{uid}` وثيقة واحدة بخريطة أجهزة، والتسجيل/
  الإلغاء **بمعاملة Firestore ذرّية** فلا يتجاوز تسجيلان متزامنان الحد
  ولا إخلاء تلقائي. الكتابة بحساب خدمة إن وُجد وإلا بتوكن المستخدم؛
  الفرض المقاوم لعبث العميل يحتاج سر حساب الخدمة + نشر قواعد
  `firestore.rules.draft` (كتابة السجل للجسر فقط)، وبدونهما قد يفشل
  التسجيل مغلقاً 503 بدل تجاوز الحد.
- `ebookKey` لا يخرج في أي رد عام: كتالوج/SEO/تعاقدات حقول بيضاء وروابط
  صور تحمل مفتاحاً محمياً تُحذف، ومستعرض الخزنة يخفي مفاتيح `books/`
  عمن لا يملك `books.ebook_file` (المطور/الأدمن يريانها)، و`/read` يشتق
  المفتاح وبريد المؤلف من `books_private/{id}` بحساب خدمة أولاً.
- ترحيل `books_private`: `ebookKey`/`authorEmail`/`ebookUrl` لا تعيش في
  وثيقة `books` (قد تُقرأ علناً). كل تحديث كتالوج بحساب خدمة يرحّل
  تلقائياً (حتى 50 كتاباً لكل تحديث، والباقي في التحديثات التالية):
  يملأ `books_private/{id}` دون مسح قيمة خاصة قائمة، ثم يحذف الحقول
  الثلاثة من `books` فعلياً. `hasEbook` وفهرس القارئ يُبنيان من الخاص،
  والكتالوج العام يبقى بلا مفتاح ولا بريد مؤلف. بلا حساب خدمة لا ترحيل
  ويخدم الفهرس القائم. قواعد `firestore.rules.draft` تمنع الحقول الثلاثة
  في `books` create/update وتقصر `books_private` على صلاحيات `books.*`
  أو الإدارة/المطور — لا عام أبداً (نشر القواعد خطوة منفصلة بعد المراجعة).
- تكامل الواجهات مطلوب قبل النشر: التطبيق/المتجر يرسلان `X-Device-Id`
  ثابتاً لكل جهاز مع `/read` الكامل ويناديان `/devices/register` عند
  الدخول ويعرضان القائمة/الإلغاء عند `DEVICE_LIMIT_REACHED`؛ بلا ذلك
  يرفض الجسر التسليم الكامل للمشتركين (فشل مغلق مقصود).

### دفع إلكتروني PayPal — خلف مفتاح `payments.online` (مطفأ افتراضياً)
الإطفاء يرفض الإنشاء والتأكيد خادمياً (403 `FEATURE_DISABLED`)، لا إخفاء
زر فقط. التدفق: أنشئ الطلب/الاشتراك أولاً (مسعّراً خادمياً)، ثم:
- `GET /payments/config` — `{online, cod, provider, mode, currency,
  storeCurrency, methods, fxRate/fxSource/fxDate, configured,
  shipping:{flat,flatEgp,currency,configured}, paypalClientId}`؛ الـClient ID
  (معرّف عام لا سر) لا يُكشف إلا والمفتاح مفعّل والتهيئة كاملة.
- `GET /admin/payments/config` — للمطور فقط: حالة الدفع والبيئة
  (Sandbox/Live)، وقيم غير سرية صريحة من إعداد عملة الكنترول
  (`fxRate/fxSource/fxDate` والشحن بعملة المتجر) وطريقة تغييرها.
  لا سر يعود أبداً. يعرضها الكنترول في بطاقة «إعدادات الجسر للمطور».
- `POST /payments/paypal/create` — `{kind:"order"|"subscription", orderId}`
  بحساب موثّق صاحب الطلب. المبلغ من إجمالي وثيقة الطلب خادمياً (أي مبلغ
  من العميل يُتجاهل)؛ PayPal لا يدعم EGP كعملة معاملة فيُحوَّل لعملة
  تحصيله (USD افتراضياً) بسعر إدارة العملة في الكنترول،
  و`PAYPAL_EGP_PER_USD` قيمة ابتدائية فقط إن غاب إعداد الكنترول. وثيقة دفع واحدة حتمية لكل طلب في
  `payments/{paymentId}`: تكرار الإنشاء يرجع المحاولة القائمة نفسها.
- يرجع `{paymentId, paypalOrderId, approveUrl, amount, currency, egpTotal}`؛
  ويطابق ما أعاده PayPal (مبلغ/عملة/`custom_id`/`reference_id`) قبل الحفظ.
- `POST /payments/paypal/capture` — `{kind, orderId, paypalOrderId}` بعد
  عودة العميل من PayPal. قبل الالتقاط: ملكية الدفعة والطلب والمستخدم
  وإجمالي الطلب الحالي مقابل المسجل عند الإنشاء (أي تغيّر يوقف ويُحيل
  للمراجعة بلا خصم). بعد الالتقاط: حالة `COMPLETED` والمبلغ والعملة
  والربط (`custom_id`/`reference_id`) مقابل المتوقع الخادمي؛ أي اختلاف
  يُحيل الدفعة `review_required` ولا يوسم الطلب مدفوعاً. النجاح يوسم
  الطلب مدفوعاً ذرّياً مع وثيقة الدفع ويعيد إصدار الفاتورة، والتأكيد
  المكرر يرجع النتيجة بلا خصم ثانٍ. كل إنشاء/التقاط/تكرار/رفض/مطابقة
  فاشلة يُسجل في `audit_logs` (`payments.create/capture/create_rejected/
  capture_rejected/mismatch/...`) بلا أسرار.
- كتابة المدفوعات ووسم «مدفوع» بحساب خدمة Firebase فقط (بدونه 503)،
  حتى لا يُزوَّر الدفع بتوكن عميل. تفعيل الاشتراك بعد التقاط ناجح آلي
  ذرّياً مع وسم الطلب (المدة/الأجهزة من وثيقة الطلب الخادمية، والتجديد
  يتراكم فوق المتبقي). الاسترجاع وWebhook غير منفذين بعد، والدفع العام
  يبقى مطفأً وSandbox هو الافتراضي حتى قرار أحمد بالتفعيل والسعر الفعلي.

### فاتورة PDF وبريد
- `POST /invoices/email` — `{orderId, kind?: "order"|"subscription"}` لصاحب
  الطلب أو الإدارة. تولّد PDF عربياً (خط Noto Naskh Arabic مضمّن مصغّراً،
  رخصة OFL) بكلام مؤسسي وبيانات تسجيل العميل (الاسم/البريد/الهاتف/العنوان/
  تاريخ إنشاء الحساب)، تحفظه خاصاً في R2 `private/invoices/{uid}/`، وترسله
  مرفقاً لبريد العميل إن هُيئ مزود بريد؛ وإلا ترجع `queued_provider`.
- `GET /invoices/:orderId.pdf` — تحميل لصاحب الطلب أو `orders.view` فقط.

### مركز تحديثات العملاء (v3.11) — بريد + واتساب يدوي + داخل الحساب + تنبيهات داخلية
صلاحيات دقيقة: `notifications.view/send_email/send_whatsapp/templates/bulk/log/settings`
(المطور/الأدمن يمران دائماً). مفاتيح: `kontrol.customer_updates` و
`notifications.auto_email` و`notifications.auto_whatsapp` مفعّلة افتراضياً،
و`notifications.bulk` مطفأ افتراضياً. إعدادات كل حدث/قناة في
`settings/notification_settings` (`events{key:{enabled,email,whatsapp}}` +
اختيار مزود غير سري)، والقوالب العربية الافتراضية في الكود وتُجاوز من
`settings/notification_templates`. متغيرات القالب: `{{customerName}}`
`{{orderNumber}}` `{{invoiceNumber}}` `{{total}}` `{{status}}`
`{{trackingUrl}}` `{{storeName}}` `{{supportEmail}}` `{{subscriptionEnd}}`
وغيرها؛ HTML البريد يُهرَّب كاملاً فلا حقن من المتغيرات.
- `GET /notifications/status` — تهيئة المزودين (بلا قيم) والمفاتيح والإعدادات.
- `GET/PUT /notifications/templates` و`GET/PUT /notifications/settings`.
- `POST /notifications/send` — `{kind, orderId, templateKey, channels,
  customSubject?, customBody?, attachInvoice?, idempotencyKey?, marketing?}`
  بصلاحية لكل قناة. `general` تسويقي افتراضياً ما لم `marketing:false`.
- `POST /notifications/event` — `{kind, orderId, event}` عند تغير الحالة
  (أسماء القوالب أو حالات مثل `paid/shipped`)؛ يحترم إعداد الحدث/القناة
  ومفتاحي الأتمتة، وعدم تكرار بمفتاح حدث+طلب+حالة.
- `GET /notifications/log?limit&search`، `POST /notifications/retry {logId}`،
  `POST /notifications/bulk` (خلف المفتاح+الصلاحية، 50 طلباً كحد أقصى)،
  `POST /notifications/test {channel}` للمطور فقط ولوجهته من
  `TEST_NOTIFY_EMAIL/PHONE` حصراً.
- إعداد المزودين من بطاقة المطور فقط في الكنترول (مركز تحديثات العملاء >
  الإعدادات التلقائية > إعداد مزودي واتساب والبريد):
  `GET/PUT /notifications/provider-config` و
  `POST /notifications/provider-config/test {channel}` (اختبار اتصال قراءة
  فقط، لا رسالة لأحد). الإعداد غير السري في R2 الخاص
  `private/settings/provider-config.json`، والأسرار (توكن واتساب، مفاتيح
  Resend/Brevo/Mailjet، verify/app secret) مشفرة AES-GCM-256 في
  `private/settings/provider-secrets.enc.json` بمفتاح مشتق من سر بيئة
  Worker واحد `PROVIDER_CONFIG_ENCRYPTION_KEY` (32 حرفاً فأكثر). بلا هذا
  السر يُرفض حفظ أي سر (`ENCRYPTION_KEY_MISSING`) ولا يُكتب نص مكشوف أبداً،
  ولا يعود أي سر للواجهة (فقط configured/source/آخر 4 مقنّعة). المحفوظ
  يتقدم على متغيرات البيئة القديمة التي تبقى بديلاً.
- الإرسال: بريد قابل للتبديل Resend/Brevo/Mailjet/`MAIL_WEBHOOK_*`
  (اختيار صريح أو auto بترتيبها مع تجاوز المستنفد)، مرسل افتراضي
  `info@safaqatkitabiya.com` بقالب الشعار الرسمي ومرفق PDF عند
  `attachInvoice`، حصص يومية/شهرية (افتراضي الخطة المجانية أو من البطاقة)
  وعدّاد في R2 الخاص؛ نفاد الحصة أو 429 = `queued_provider` قابل لإعادة
  المحاولة من السجل، ومفتاح إيقاف بريد/واتساب في البطاقة.
  واتساب Meta Cloud API: داخل نافذة خدمة 24 ساعة (تُتتبع من رسائل العميل
  الواردة في الـWebhook بهاش الرقم) نص حر + مستند فاتورة برابط موقّع،
  وخارجها قالب utility معتمد (اسم عام أو لكل حدث، معاملاته بالترتيب:
  اسم العميل، رقم الطلب، الحالة، ورابع اختياري رابط الفاتورة إن فُعّل في
  البطاقة)؛ بلا قالب خارج النافذة = `queued_provider` بصدق.
  غياب المزود = `queued_provider` محفوظ في `notification_log` بحمولة إعادة
  محاولة، وفشل المزود = `failed` بخطأ مختصر بلا أسرار.
- `GET /invoices/link/:token` — رابط فاتورة HMAC-SHA256 بسر
  `NOTIFY_LINK_SECRET` (16 حرفاً فأكثر) ينتهي بعد 72 ساعة ويخدم PDF من R2؛
  بلا السر لا يُولَّد أي رابط عام.
- `GET/POST /webhooks/whatsapp` — تحقق `WHATSAPP_VERIFY_TOKEN` (وتوقيع
  `WHATSAPP_APP_SECRET` إن ضُبط) وتحديث حالة التسليم في السجل.
- تفضيلات العميل `users/{uid}.notificationPrefs`: التسويقي يحترم إلغاء
  الاشتراك، والمعاملة لا تُمنع به، وواتساب يحتاج رقماً دولياً صالحاً
  (تطبيع محلي مصري/سعودي/يمني) وموافقة صريحة `false` تُحترم دائماً.
  كل إرسال/طابور يكتب `users/{uid}/notifications`، وكل فشل/طابور يكتب
  `admin_alerts`. الكتابة المميزة تحتاج حساب خدمة Firebase كما أعلاه.

### تنبيهات داخلية للموظفين + واتساب يدوي (v3.11)
- عند إنشاء طلب (`POST /orders/create`) أو اشتراك (`POST /subscriptions/order`)
  أو التقاط دفع مؤكد (`POST /payments/paypal/capture`) يُطلق تنبيه داخلي فوري
  للموظفين المسؤولين **بريداً وإشعار كنترول فقط** (لا واتساب API في هذا المسار):
  إشعار الكنترول يُحفظ دائماً في R2 الخاص `private/internal-alerts/alerts/`
  (+ مرآة `admin_alerts` عند الإمكان) حتى بلا مزود بريد، والبريد
  `queued_provider` عند غياب المزود/نفاد الحصة بلا ادعاء إرسال ويُعاد من السجل.
  منع تكرار حتمي حدث+طلب(+دفعة) لكل مستلم، وبيانات لازمة فقط
  (رقم/إجمالي/حالة/باقة + رابط الطلب في الكنترول `?view=orders|subscriptions&focus=`).
- المستلمون في R2 الخاص `private/settings/internal-alert-recipients.json`
  (بريد/أحداث/تفعيل، بلا أسرار)؛ بلا إعداد محفوظ: إدارة الدار + المطور
  افتراضياً وأي حفظ يستبدلهم. نقاط الكنترول:
  `GET /notifications/internal-alerts` (صلاحية `notifications.alerts_view`)،
  `PUT .../recipients` (`alerts_edit`)، `POST .../test` (`alerts_test`،
  لمستلم من القائمة فقط)، `POST .../retry`، `POST .../ack` (إغلاق الإشعار).
  مفتاح ميزة `kontrol.internal_alerts` (مفعّل افتراضياً) وإيقاف بيئة
  `INTERNAL_ALERTS_ENABLED=false`.
- مزود البريد من البيئة وحدها إن شئت: `EMAIL_PROVIDER=auto|resend|brevo|mailjet|webhook|none`
  يلزم ويتقدم على البطاقة/الإعدادات، `EMAIL_ENABLED=false` مفتاح إيقاف فوري،
  `EMAIL_DAILY_LIMIT`/`EMAIL_MONTHLY_LIMIT` يتقدمان على حد البطاقة، والأسرار
  `RESEND_API_KEY`/`BREVO_API_KEY`/`MAILJET_API_KEY`+`MAILJET_SECRET_KEY`
  في بيئة Worker فقط. عدّاد الحصة لكل مزود على حدة (افتراضي المجاني:
  Resend ‏100/يوم 3000/شهر، Brevo ‏300/يوم 9000/شهر، Mailjet ‏200/يوم
  6000/شهر)؛ نفاد مزود في auto يتجاوزه للتالي، ووحده = طابور.
- الفاتورة تُحفظ في حساب العميل بالموقع (`users/{uid}/notifications` + PDF خاص)
  وتُرسل بريداً في الوقت نفسه عند إنشاء الطلب/الاشتراك/الدفع؛ عند غياب
  المزود أو نفاد الحصة تبقى `queued_provider` في سجل/طابور
  (`private/email-queue/` + مرآة `notification_log`) قابلة لإعادة المحاولة
  من تبويب السجل، ونسختها محفوظة عند العميل. مفتاح `store.invoice_email`
  مفعّل افتراضياً وإطفاؤه يوقف البريد فقط لا الحفظ في الحساب.
- واتساب العملاء **يدوي بالكامل** بقرار أحمد: زر لكل تحديث/حالة في الكنترول
  يفتح `wa.me` برقم العميل والنص المؤسسي جاهزاً ببيانات الطلب والفاتورة
  والموظف يضغط إرسال بنفسه؛ التسجيل اختياري عبر
  `POST /notifications/manual-log` بصلاحية `notifications.send_whatsapp`
  وبحالة صادقة `manual_sent` (أكّد الموظف) أو `manual_opened` (فُتح فقط)،
  مع نسخة التحديث في حساب العميل عند التأكيد. لا ربط ولا API جديد.

### إشعارات تطبيق SAAD FCM + تحديث التطبيق (v3.11)
FCM HTTP v1 من سر بيئة Worker واحد `FIREBASE_SERVICE_ACCOUNT_JSON` (JSON حساب
الخدمة كاملاً كما ينزله Firebase؛ لا قيمة له في الكود ولا تعود لأي واجهة).
الصلاحية `app.notify` في الكتالوج، **للمطور أو بمنح صريح فقط — ليست من
افتراضيات إدارة الدار ولا تمر المديرة بصفتها** (المنح الصريح في وثيقتها
`admin_accounts`/`staff_accounts` وحده يفتحها لها). الإرسال إلى موضوع
`saad_all` حصراً، وبلا السر يرجع 503 `FCM_NOT_CONFIGURED` بصدق.
- `POST /app/notifications/broadcast` — `{title, body, imageUrl?, link?, data?,
  idempotencyKey?}` بصلاحية `app.notify`. صورة https فقط، وبيانات مسطحة بلا
  مفاتيح محجوزة، وموضوع غير `saad_all` يُرفض.
- `POST /app/notifications/new-book` — `{bookId, title?, body?, force?}`:
  يتحقق خادمياً أن الكتاب موجود و`published:true` وغير مخفي وله غلاف https
  (غير المنشور/بلا غلاف = 422 بلا إرسال)، ويرسل بصورة الغلاف من وثيقة الكتاب
  نفسها إلى `saad_all` مع `data{type:new_book,bookId,coverUrl,url}`. منع
  تكرار في R2 الخاص `private/app-notifications/dedupe/` (إعادة الإرسال ترجع
  `duplicate:true` بلا إرسال ثانٍ؛ `force:true` الصريح وحده يعيد، وفشل FCM
  يحرر الحجز لإعادة المحاولة).
- `GET /app/notifications/status` و`GET /app/notifications/log?limit=` —
  بصلاحية `app.notify`: تهيئة FCM (قيمة منطقية فقط) والموضوع وآخر إرسال،
  وسجل الإرسال/الفشل من R2 الخاص `private/app-notifications/log/` (بلا أسرار).
- `GET /app/update?versionCode=` — عام: أحدث إصدار نشط من `app_releases`
  بأعلى `versionCode` وله `apkUrl` https (غير النشط يُتجاهل)، مع
  `hasUpdate` مقابل رقم بناء العميل و`latest{versionName,versionCode,apkUrl,
  changelog,mandatory}`.
- `GET /health` يضيف `fcmConfigured`/`appNotifyTopic` (تهيئة فقط).

### ملفات وصلاحيات دقيقة
- `POST /upload` — الموظف يحتاج فعل وحدته (مثلاً `books.ebook_file` لملفات
  الكتب، `contracts.create` لصور التعاقدات) لا مجرد كونه موظفاً؛ المفاتيح
  الخشنة القديمة (`books:true`) تُترجم تلقائياً. سقوف حجم وفحص توقيع ملف.
  مجلد `private/receipts` لإيصالات جديدة خاصة بصاحبها.
- `GET /receipts/:uid/:file` — صاحب الإيصال أو `orders.view_receipts` فقط.
- `DELETE /delete` — حذف مقيد بنطاق صلاحية الوحدة + `files.delete` للموظف.
- `GET /admin/stats` `/admin/files` — إدارة أو `storage.view`.
- `POST /admin/features` — تبديل مفتاح ميزة، **للمطور فقط** خادمياً.
  يُحفظ في R2 الخاص بالجسر (`private/settings/features.json`، لا يُخدم
  علناً ولا يُحذف من مستعرض الملفات) بعد التحقق التشفيري من توكن Firebase
  ودور المطور، فلا يحتاج سر حساب خدمة ولا قاعدة Firestore منشورة؛
  وتُزامَن نسخة `settings/features` في Firestore عند الإمكان فقط.
- `GET /admin/features` — كل المفاتيح لفريق الكنترول (مطور/إدارة/موظف).
- `GET /features` — المفاتيح العامة فقط، من وثيقة R2 نفسها.
- `GET /admin/permissions` — سجل الصلاحيات الدقيقة وصلاحيات المستدعي.
- بيانات الكتاب الخاصة للكنترول (القراءة والكتابة بحساب الخدمة حصراً،
  وبلاه 503 `SERVICE_ACCOUNT_REQUIRED`؛ الردود `no-store`):
  `POST /admin/books-private` `{bookId, ebookKey, authorEmail}` بصلاحية
  `books.create` أو `books.edit` أو إدارة/مطور (حقل غائب = بلا تغيير،
  وفارغ صريح = مسح؛ يحذف أيضاً أي حقول قديمة من `books` ويزامن فهرس
  القارئ، ولا يعيد المفتاح في الرد)؛
  `GET /admin/books-private/:id` بصلاحية `books.view` أو `books.edit`
  أو إدارة/مطور يعيد `{ok, bookId, exists, ebookKey, authorEmail}`؛
  `DELETE /admin/books-private/:id` بصلاحية `books.delete` أو إدارة/مطور
  (يحذف الخاص وحقول `books` القديمة ومدخل الفهرس)؛
  `POST /admin/books-private/migrate` للإدارة/المطور فقط: ترحيل فوري
  كامل يعيد أعداداً فقط (`scanned/candidates/migrated/privateWritten/
  fieldsDeleted/failed/remaining`) بلا أي قيم.
- `GET /read?bookId=&preview=1` — معاينة مقتطعة فعلياً (مرحلة 1، كما هي).

## التهيئة المطلوبة قبل الإنتاج (أسرار بأسمائها فقط)

في Cloudflare Worker ← Settings ← Variables and Secrets:
1. **بريد الفواتير** (أحدهما):
   - `RESEND_API_KEY` (Secret) + `INVOICE_FROM_EMAIL` (مثلاً
     `info@safaqatkitabiya.com` بعد توثيق النطاق لدى المزود بـSPF/DKIM)، أو
   - `MAIL_WEBHOOK_URL` + `MAIL_WEBHOOK_TOKEN` (Secret).
   بدونهما تصدر الفاتورة وتُحفظ ولا تُرسل (`queued_provider`) — لا إرسال وهمي.
2. **حساب خدمة Firebase** (للكتابة المميزة ومنع تجاوز العميل المباشر وإشعارات
   FCM): `FIREBASE_SERVICE_ACCOUNT_JSON` (Secret، JSON كامل — الأساس لإشعارات
   التطبيق)، أو المتغيران المنفصلان `FIREBASE_SA_CLIENT_EMAIL` +
   `FIREBASE_SA_PRIVATE_KEY` (كلاهما Secret) للكتابة المميزة فقط.
   خطوات آمنة من حساب الدار نفسه (لا حسابات جديدة من الجسر ولا سر في كود/محادثة):
   Firebase Console ← مشروع `safaqat-kitabiya` ← Project settings ←
   Service accounts ← Generate new private key (ملف JSON يُحفظ عند الدار
   ولا يُرفع لأي مستودع)؛ ثم Cloudflare ← Workers ← `safaqat-bridge` ←
   Settings ← Variables and Secrets ← إضافة Secret باسم
   `FIREBASE_SERVICE_ACCOUNT_JSON` ولصق محتوى الملف كاملاً، أو سرّين
   منفصلين بقيمتي `client_email` و`private_key` من الملف نفسه (المفتاح
   كما هو بسطوره أو بـ`\n` حرفية، والجسر يقبل الصورتين ويتحقق من شكله).
   ثم Deploy/إعادة نشر الجسر والتحقق: `GET /health` يعيد
   `serviceAccountConfigured:true` و`serviceAccountSource:"json"|"split"`
   (قيم منطقية فقط، لا سر)، و`fcmConfigured:true` للـJSON فقط. عند
   تسرب/تبديل: احذف المفتاح القديم من Firebase وأنشئ غيره وحدّث السر.
   بدونه يكتب الجسر بتوكن العميل، فيبقى منع الكتابة المباشرة رهن قواعد
   Firestore وحدها (انظر `firestore.rules.draft`). استثناء: مفاتيح
   الميزات ومناطق الشحن لا تحتاجه (تُحفظ في R2 الخاص بالجسر، ومزامنة
   Firestore تتم تلقائياً متى وُجد).
3. **PayPal** (لا تُفعَّل قبل اكتمالها + حساب الخدمة أعلاه):
   - `PAYPAL_CLIENT_ID` + `PAYPAL_CLIENT_SECRET` (Secret) من تطبيق
     developer.paypal.com (Sandbox أولاً للتجربة، ثم Live).
   - `PAYPAL_MODE` = `sandbox` (الافتراضي) أو `live` صراحة عند التشغيل.
   - `PAYPAL_EGP_PER_USD` = قيمة ابتدائية فقط لسعر تحويل الجنيه للدولار
     إن غاب إعداد العملة المحفوظ من الكنترول (إعداد الكنترول يغلب دائماً؛
     بلا سعر صالح يرفض الدفع ولا يخمّن سعراً).
   - اختيارياً `PAYPAL_RETURN_URL` / `PAYPAL_CANCEL_URL` (الافتراضي أصل المتجر).
   تنبيه: فتح حساب PayPal للاستلام والسحب قد يتطلب تحقق هوية/حساباً
   بنكياً حسب البلد، والاستلام غير متاح في كل الدول؛ وPayPal يخصم عمولة
   عن كل عملية. تأكد من أهلية حساب الاستلام قبل قلب المفتاح.
4. **مركز تحديثات العملاء** (v3.9): الطريق الأساسي بطاقة المطور في الكنترول،
   وتحتاج سر بيئة واحداً فقط: `PROVIDER_CONFIG_ENCRYPTION_KEY` (Secret،
   32 حرفاً فأكثر، قيمة عشوائية طويلة) لتشفير الأسرار المحفوظة من البطاقة.
   بديل البيئة الكامل ما زال يعمل: `NOTIFY_FROM_EMAIL`/`INVOICE_FROM_EMAIL`،
   `RESEND_API_KEY`/`BREVO_API_KEY`/`MAILJET_API_KEY`+`MAILJET_SECRET_KEY`/
   `MAIL_WEBHOOK_URL`+`MAIL_WEBHOOK_TOKEN`، واتساب `WHATSAPP_TOKEN` (Secret)
   + `WHATSAPP_PHONE_NUMBER_ID` + اختيارياً `WHATSAPP_WABA_ID` /
   `WHATSAPP_TEMPLATE_NAME` / `WHATSAPP_TEMPLATE_LANG` /
   `WHATSAPP_VERIFY_TOKEN` (Secret) / `WHATSAPP_APP_SECRET` (Secret) /
   `WHATSAPP_API_VERSION`، ورابط الفاتورة `NOTIFY_LINK_SECRET` (Secret،
   16 حرفاً فأكثر)، واختبار المطور `TEST_NOTIFY_EMAIL` / `TEST_NOTIFY_PHONE`.
   بلا مزود تبقى الرسائل `queued_provider` في السجل ولا تُدّعى مرسلة.
5. متغيرات عادية: `FIREBASE_PROJECT_ID`، `STORE_ORIGIN` (في wrangler.toml).

## ربط الفهرسة بنطاق المتجر (Cloudflare، بلا كود)
الخريطة تعمل الآن على نطاق الجسر وتشير لروابط المتجر. لتقديمها من نطاق
المتجر نفسه أضف Routes على منطقة safaqatkitabiya.com إلى هذا الـWorker:
`safaqatkitabiya.com/sitemap.xml` و`safaqatkitabiya.com/robots.txt`
(واختيارياً `www.` مثلهما)، ثم أرسل الخريطة في Search Console وBing.

## اختبارات
`node --test tests/*.mjs` — تشمل bridge وp0-security وphase5 وshipping (بذرة/مطابقة/جماعي/طلب/SA) وapp-notifications (FCM/صلاحية app.notify/تحديث) وprovider-config وinternal-alerts
وseo-bundle وcurrency (معاينة/تطبيق/تراجع/صلاحيات/PayPal بسعر الكنترول) وbooks-private (ترحيل/حذف حقول/كتالوج بلا تسريب/صلاحيات نقاط الكنترول)؛ محاكاة Firestore/R2/بريد/PayPal/caches.default وJWT
حقيقي: sitemap، كتالوج/تعاقدات، تسعير وكوبون ذرّي، اشتراك، دفع PayPal
(رفض والمفتاح مطفأ، تحويل خادمي، منع تكرار، عدم تطابق مبلغ)، فاتورة PDF
وبريد، صلاحيات دقيقة، إيصالات خاصة، مفاتيح ميزات، مركز تحديثات العملاء
(قوالب/هاتف/طابور/واتساب يدوي/رابط موقّع/Webhook/تفضيلات/جماعي)،
تنبيهات داخلية وفاتورة محفوظة في حساب العميل، معاينات باكج/SEO، وانحدار مرحلة 1.
