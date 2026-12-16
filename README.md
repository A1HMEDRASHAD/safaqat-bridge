# جسر صفقات كتابية (safaqat-bridge) — v3.8

Cloudflare Worker + R2 + Firebase Auth (RS256). لا أسرار في الكود؛ الأسرار
تُضبط في بيئة Worker فقط (انظر «التهيئة المطلوبة»).

## نقاط النهاية

### عامة / فهرسة
- `GET /health` — جاهزية، وهل مزودا بريد الفواتير/الإشعارات وواتساب ورابط الفاتورة الموقّع مهيأة (بلا قيم أسرار).
- `GET /sitemap.xml` — خريطة ديناميكية: كل الكتب المنشورة والمؤلفين بروابط
  متجر حقيقية (`?p=book&id=` / `?p=author&id=`) + التعاقدات المنشورة +
  صفحات ثابتة، مع `lastmod` حقيقي. تُبنى بصفحات Firestore (300/صفحة).
- `GET /robots.txt` — يمنع مسارات الإدارة/القراءة/الإيصالات/الفواتير.
- `GET /catalog/books.json` — كتالوج خفيف كامل للبحث (حقول بيضاء فقط:
  بلا `ebookKey` ولا بريد مؤلف).
- `GET /contracts` — التعاقدات **المنشورة فقط** بحقول بيضاء (المسودات محجوبة).
- `GET /seo/book/:id` `/seo/author/:id` `/seo/contract/:id` — صفحة قابلة
  للزحف: canonical + OpenGraph + JSON-LD (Book/Offer، Person، NewsArticle)،
  وغير المنشور 404 مع `noindex`.
- `GET /features` — مفاتيح الميزات العامة. الشراء كضيف ملغي دائماً.

### شراء بحساب موثّق فقط (لا ضيف)
- `POST /orders/create` — `{items:[{bookId,qty}], couponCode?, customer:{name,phone,address}}`.
  السعر من `paperPrice` والمخزون من `paperStock` والخصم من الكوبون خادمياً؛
  أي سعر من العميل يُتجاهل. استهلاك الكوبون ذرّي بمعاملة Firestore مع
  `coupon_redemptions/{code}_{uid}` (لا إعادة استخدام لنفس العميل).
  يدعم `Idempotency-Key`. يُصدر فاتورة PDF آلياً ما لم `sendInvoice:false`.
- `POST /subscriptions/order` — `{packageId, couponCode?, ...}`؛ السعر والمدة
  من وثيقة الباقة، ومدة/سعر غير موجبين يُرفضان (لا اشتراك دائم بصفر).
  `paymentMode:"paypal"` في الطلب/الاشتراك يجعل الحالة `pending_payment`
  ويُرفض 403 ما دام مفتاح الدفع الإلكتروني مطفأً؛ الافتراضي دفع عند
  الاستلام (`whatsapp_cod`) خلف مفتاح `payments.cod` المفعّل افتراضياً.

### اشتراك وأجهزة: تسليم كامل خادمياً بحد فعلي (v3.8)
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
  المفتاح من `books_private/{id}` بحساب خدمة إن وُجدت وإلا من وثيقة
  الكتاب. يبقى نقل `ebookKey` فعلياً إلى `books_private` وحذفه من
  `books` (قواعدها قد تسمح بقراءة عامة) خطوة بيانات/قواعد قبل الإنتاج.
- تكامل الواجهات مطلوب قبل النشر: التطبيق/المتجر يرسلان `X-Device-Id`
  ثابتاً لكل جهاز مع `/read` الكامل ويناديان `/devices/register` عند
  الدخول ويعرضان القائمة/الإلغاء عند `DEVICE_LIMIT_REACHED`؛ بلا ذلك
  يرفض الجسر التسليم الكامل للمشتركين (فشل مغلق مقصود).

### دفع إلكتروني PayPal — خلف مفتاح `payments.online` (مطفأ افتراضياً)
الإطفاء يرفض الإنشاء والتأكيد خادمياً (403 `FEATURE_DISABLED`)، لا إخفاء
زر فقط. التدفق: أنشئ الطلب/الاشتراك أولاً (مسعّراً خادمياً)، ثم:
- `GET /payments/config` — `{online, cod, provider, mode, currency,
  configured, paypalClientId}`؛ الـClient ID (معرّف عام لا سر) لا يُكشف
  إلا والمفتاح مفعّل والتهيئة كاملة، لتستخدمه مكتبة PayPal JS في المتجر.
- `POST /payments/paypal/create` — `{kind:"order"|"subscription", orderId}`
  بحساب موثّق صاحب الطلب. المبلغ من إجمالي وثيقة الطلب خادمياً (أي مبلغ
  من العميل يُتجاهل)؛ PayPal لا يدعم EGP كعملة معاملة فيُحوَّل للدولار
  بسعر `PAYPAL_EGP_PER_USD` من البيئة. وثيقة دفع واحدة حتمية لكل طلب في
  `payments/{paymentId}`: تكرار الإنشاء يرجع المحاولة القائمة نفسها.
  يرجع `{paymentId, paypalOrderId, approveUrl, amount, currency, egpTotal}`.
- `POST /payments/paypal/capture` — `{kind, orderId, paypalOrderId}` بعد
  موافقة العميل في PayPal. يتحقق خادمياً من حالة الالتقاط `COMPLETED`
  والمبلغ والعملة والربط (`custom_id`) مقابل المتوقع المسجل عند الإنشاء؛
  أي اختلاف يُحيل الدفعة `review_required` ولا يوسم الطلب مدفوعاً. النجاح
  يوسم الطلب `status:"paid"` + `paymentStatus:"paid"` ذرّياً مع وثيقة
  الدفع، ويعيد إصدار الفاتورة. التأكيد المكرر يرجع النتيجة بلا خصم ثانٍ.
- كتابة المدفوعات ووسم «مدفوع» بحساب خدمة Firebase فقط (بدونه 503)،
  حتى لا يُزوَّر الدفع بتوكن عميل. تفعيل الاشتراك بعد الدفع يبقى خطوة
  إدارة/كنترول حالياً، والاسترجاع وWebhook غير منفذين بعد (قبل التشغيل
  الحي: انظر ملف مرحلة 2).

### فاتورة PDF وبريد
- `POST /invoices/email` — `{orderId, kind?: "order"|"subscription"}` لصاحب
  الطلب أو الإدارة. تولّد PDF عربياً (خط Noto Naskh Arabic مضمّن مصغّراً،
  رخصة OFL) بكلام مؤسسي وبيانات تسجيل العميل (الاسم/البريد/الهاتف/العنوان/
  تاريخ إنشاء الحساب)، تحفظه خاصاً في R2 `private/invoices/{uid}/`، وترسله
  مرفقاً لبريد العميل إن هُيئ مزود بريد؛ وإلا ترجع `queued_provider`.
- `GET /invoices/:orderId.pdf` — تحميل لصاحب الطلب أو `orders.view` فقط.

### مركز تحديثات العملاء (v3.6) — بريد + واتساب + داخل الحساب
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
- الإرسال: بريد Resend (`RESEND_API_KEY` + `NOTIFY_FROM_EMAIL` أو
  `INVOICE_FROM_EMAIL`) مع مرفق PDF عند `attachInvoice`، أو `MAIL_WEBHOOK_*`؛
  واتساب Meta Cloud API (`WHATSAPP_TOKEN` + `WHATSAPP_PHONE_NUMBER_ID`)،
  قالب معتمد `WHATSAPP_TEMPLATE_NAME/LANG` إن ضُبط (معاملاته بالترتيب:
  اسم العميل، رقم الطلب، الحالة) وإلا نص + مستند فاتورة برابط موقّع.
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

### ملفات وصلاحيات دقيقة
- `POST /upload` — الموظف يحتاج فعل وحدته (مثلاً `books.ebook_file` لملفات
  الكتب، `contracts.create` لصور التعاقدات) لا مجرد كونه موظفاً؛ المفاتيح
  الخشنة القديمة (`books:true`) تُترجم تلقائياً. سقوف حجم وفحص توقيع ملف.
  مجلد `private/receipts` لإيصالات جديدة خاصة بصاحبها.
- `GET /receipts/:uid/:file` — صاحب الإيصال أو `orders.view_receipts` فقط.
- `DELETE /delete` — حذف مقيد بنطاق صلاحية الوحدة + `files.delete` للموظف.
- `GET /admin/stats` `/admin/files` — إدارة أو `storage.view`.
- `POST /admin/features` — تبديل مفتاح ميزة، **للمطور فقط** خادمياً.
- `GET /admin/permissions` — سجل الصلاحيات الدقيقة وصلاحيات المستدعي.
- `GET /read?bookId=&preview=1` — معاينة مقتطعة فعلياً؛ الكامل/التنزيل ببوابة الاشتراك والأجهزة أعلاه.

## التهيئة المطلوبة قبل الإنتاج (أسرار بأسمائها فقط)

في Cloudflare Worker ← Settings ← Variables and Secrets:
1. **بريد الفواتير** (أحدهما):
   - `RESEND_API_KEY` (Secret) + `INVOICE_FROM_EMAIL` (مثلاً
     `info@safaqatkitabiya.com` بعد توثيق النطاق لدى المزود بـSPF/DKIM)، أو
   - `MAIL_WEBHOOK_URL` + `MAIL_WEBHOOK_TOKEN` (Secret).
   بدونهما تصدر الفاتورة وتُحفظ ولا تُرسل (`queued_provider`) — لا إرسال وهمي.
2. **حساب خدمة Firebase** (للكتابة المميزة ومنع تجاوز العميل المباشر):
   `FIREBASE_SA_CLIENT_EMAIL` + `FIREBASE_SA_PRIVATE_KEY` (Secret).
   بدونه يكتب الجسر بتوكن العميل، فيبقى منع الكتابة المباشرة رهن قواعد
   Firestore وحدها (انظر `firestore.rules.draft`).
3. **PayPal** (لا تُفعَّل قبل اكتمالها + حساب الخدمة أعلاه):
   - `PAYPAL_CLIENT_ID` + `PAYPAL_CLIENT_SECRET` (Secret) من تطبيق
     developer.paypal.com (Sandbox أولاً للتجربة، ثم Live).
   - `PAYPAL_MODE` = `sandbox` (الافتراضي) أو `live` صراحة عند التشغيل.
   - `PAYPAL_EGP_PER_USD` = سعر تحويل الجنيه للدولار الذي يقرره أحمد
     (رقم عادي لا سر؛ بلا قيمة صالحة يرفض الدفع ولا يخمّن سعراً).
   - اختيارياً `PAYPAL_RETURN_URL` / `PAYPAL_CANCEL_URL` (الافتراضي أصل المتجر).
   تنبيه: فتح حساب PayPal للاستلام والسحب قد يتطلب تحقق هوية/حساباً
   بنكياً حسب البلد، والاستلام غير متاح في كل الدول؛ وPayPal يخصم عمولة
   عن كل عملية. تأكد من أهلية حساب الاستلام قبل قلب المفتاح.
4. **مركز تحديثات العملاء** (v3.6): `NOTIFY_FROM_EMAIL` (اختياري، وإلا
   `INVOICE_FROM_EMAIL`)، واتساب: `WHATSAPP_TOKEN` (Secret) +
   `WHATSAPP_PHONE_NUMBER_ID` + اختيارياً `WHATSAPP_TEMPLATE_NAME` /
   `WHATSAPP_TEMPLATE_LANG` / `WHATSAPP_VERIFY_TOKEN` (Secret) /
   `WHATSAPP_APP_SECRET` (Secret) / `WHATSAPP_API_VERSION`، ورابط الفاتورة:
   `NOTIFY_LINK_SECRET` (Secret، 16 حرفاً فأكثر)، واختبار المطور:
   `TEST_NOTIFY_EMAIL` / `TEST_NOTIFY_PHONE`. بلا مزود تبقى الرسائل
   `queued_provider` في السجل ولا تُدّعى مرسلة.
5. متغيرات عادية: `FIREBASE_PROJECT_ID`، `STORE_ORIGIN` (في wrangler.toml).

## ربط الفهرسة بنطاق المتجر (Cloudflare، بلا كود)
الخريطة تعمل الآن على نطاق الجسر وتشير لروابط المتجر. لتقديمها من نطاق
المتجر نفسه أضف Routes على منطقة safaqatkitabiya.com إلى هذا الـWorker:
`safaqatkitabiya.com/sitemap.xml` و`safaqatkitabiya.com/robots.txt`
(واختيارياً `www.` مثلهما)، ثم أرسل الخريطة في Search Console وBing.

## اختبارات
`node --test tests/bridge.test.mjs` — محاكاة Firestore/R2/بريد/PayPal وJWT
حقيقي: sitemap، كتالوج/تعاقدات، تسعير وكوبون ذرّي، اشتراك، دفع PayPal
(رفض والمفتاح مطفأ، تحويل خادمي، منع تكرار، عدم تطابق مبلغ)، فاتورة PDF
وبريد، صلاحيات دقيقة، إيصالات خاصة، مفاتيح ميزات، مركز تحديثات العملاء
(قوالب/هاتف/طابور/واتساب/رابط موقّع/Webhook/تفضيلات/جماعي)، حد أجهزة
الاشتراك (تسجيل/رفض فوق الحد/خروج/سباق ذرّي/بوابة قراءة وتنزيل/تسريب
مفتاح)، وانحدار مرحلة 1.
