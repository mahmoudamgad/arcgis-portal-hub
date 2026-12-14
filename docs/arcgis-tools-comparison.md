# مقارنة أدوات ArcGIS Web MCP مقابل arcgis-portal-mcp

المصدران: كود السيرفر ده (20 أداة، في `src/tools`) و https://github.com/Asem-D/arcgis-portal-mcp (81 أداة). الأسماء والأوصاف والـ endpoints مستخرجة من الكود نفسه لا من الـ README: `src/tools` لكل أداة هنا، و arcgis_portal_mcp/server.py و client.py في المشروع التاني. كل مسار في العمود الأخير نسبي إلى /sharing/rest إلا ما ذُكر غير ذلك.

الفرق الجوهري في سطر: السيرفر ده بيبني تطبيقات (Dashboards وExB) بكتابة JSON، والمشروع التاني بيدير ويتحكم ويشرّف لكن مابيبنيش تطبيقات ومابيلمسش resources العناصر خالص.

## 1. أدوات ArcGIS Web MCP (السيرفر ده)

| الأداة | الوظيفة | الـ endpoint المستخدم |
|---|---|---|
| portal_whoami | مين المتصل: المستخدم والدور والمؤسسة والصلاحيات | /sharing/rest/community/self |
| portal_search | بحث عن items بنص أو نوع أو مالك أو وسوم | /sharing/rest/search |
| portal_geocode | عنوان إلى إحداثيات والعكس بخدمة المؤسسة | {geocoder}/findAddressCandidates و {geocoder}/reverseGeocode |
| portal_geometry | تحويل إسقاط وبافر وقياس مساحات وأطوال بدون credits | حساب محلي بدون REST |
| portal_audit | مراجعة قراءة فقط: مشاركة عامة، طبقات قابلة للتعديل، items غير مستخدمة، credits | /community/self و /search |
| portal_item | قراءة وتحديث ونقل وحماية وحذف item، والتبعيات، والتصدير | /content/items/{id} و /content/items/{id}/data و /content/items/{id}/dependencies و /content/users/{u}/export و /content/users/{u}/items/{id}/status |
| portal_folders | عرض وإنشاء وحذف مجلدات المحتوى | /content/users/{u} و /content/users/{u}/createFolder و /content/users/{u}/{folderId}/delete |
| portal_share | مشاركة مع المؤسسة أو مجموعات أو العامة | /content/items/{id}/groups و /content/users/{owner}/items/{id} |
| portal_publish | نشر CSV أو GeoJSON أو ملف كطبقة hosted | /content/features/analyze و /content/users/{u}/publish و /content/users/{u}/items/{id}/status |
| portal_layer_query | وصف طبقة واستعلام صفوف وإحصاءات وقيم مميزة ومرفقات | {layer}/query و {layer}?f=json |
| portal_layer_edit | إضافة وتعديل وحذف features وحساب حقول ومرفقات | {layer}/applyEdits و {layer}/addFeatures و {layer}/updateFeatures و {layer}/deleteFeatures |
| portal_layer_schema | حقول وأنواع ومجالات وقدرات الطبقة، وإنشاء خدمة فاضية | {layer}?f=json و /content/users/{u}/createService |
| portal_map | إنشاء وتعديل web maps: طبقات ونوافذ منبثقة وتنسيق وفلاتر وخريطة أساس | /content/users/{u}/addItem و /content/items/{id}/data و /content/users/{owner}/items/{id}/update و /portals/self |
| portal_arcade | تعبيرات Arcade: قوالب وتحقق على الحقول ونوافذ منبثقة وتسميات | /content/items/{id}/data و {layer}?f=json |
| portal_app | بناء التطبيقات: dashboard و experience (ExB) و instant و storymap و survey و fieldmaps و quickcapture و hub و exb_widget | /content/users/{u}/{folder}/addItem و /content/users/{u}/items/{id}/update و /content/users/{u}/items/{id}/addResources و /content/users/{u}/addRelationship و /portals/self |
| portal_solutions | كتالوج ArcGIS Solutions قراءة فقط | /search و /content/items/{id}/data |
| portal_survey123 | مسودة أو نشر استبيان Survey123 من XLSForm | /content/users/{u}/addItem و /content/items/{id}/data و /content/items/{id}/resources و /content/items/{id}/relatedItems |
| portal_groups | إدارة المجموعات والأعضاء | /community/groups و /community/createGroup و /community/groups/{id}/update و /delete و /users |
| portal_rest | أي طلب REST بتوكن المستخدم، GET أو POST مع ملف multipart | {portal}/sharing/rest/{path} |
| portal_batch | حتى 10 استدعاءات في طلب واحد مع إعادة استخدام النتائج | تجميع، بدون endpoint خاص |

## 2. أدوات Asem-D/arcgis-portal-mcp

| الأداة | الوظيفة | الـ endpoint المستخدم |
|---|---|---|
| connect_portal | الاتصال بالبورتال: توكن أو مستخدم وكلمة سر أو OAuth أو client credentials | /sharing/rest/generateToken و /portals/self |
| search_content | بحث في محتوى البورتال | /search |
| get_item_details | بيانات item الوصفية | /content/items/{id} |
| list_layers | طبقات خدمة feature أو map | {service}?f=json |
| describe_layer | مخطط الطبقة: حقول وأنواع ومجالات | {layer}?f=json |
| get_gp_task_info | وصف خدمة أو مهمة geoprocessing | {GPServer}/{task}?f=json |
| query_features | استعلام features بشرط WHERE أو bbox أو إحصاءات | {layer}/query |
| list_users | قائمة مستخدمي البورتال | /portals/self/users |
| list_groups | قائمة مجموعات البورتال | /portals/self/groups |
| portal_health | صحة البورتال وإصداره | /portals/self و /portaladmin/healthCheck |
| server_status | حالة سيرفر MCP نفسه: متصل ولا لأ | محلي بدون REST |
| clone_item | نسخ item داخل نفس البورتال مع بياناته | /content/users/{owner}/addItem |
| move_items | نقل ملكية items بين المستخدمين | /content/users/{owner}/transfer |
| check_service_health | فحص خدمة GIS | {service}?f=json |
| list_server_services | خدمات الهوستنج سيرفر (أدمن) | /portaladmin/services |
| get_service_details | إعدادات خدمة كاملة (أدمن) | /portaladmin/services/{...} |
| start_service | تشغيل خدمة موقوفة | /portaladmin/services/{...}/start |
| stop_service | إيقاف خدمة | /portaladmin/services/{...}/stop |
| list_server_machines | ماكينات موقع السيرفر | /portaladmin/machines |
| list_data_stores | مخازن البيانات المسجلة | /portaladmin/data/items |
| add_features | إضافة features لطبقة | {layer}/addFeatures |
| update_features | تعديل features موجودة | {layer}/updateFeatures |
| delete_features | حذف features بـ OBJECTID أو WHERE | {layer}/deleteFeatures |
| apply_edits_batch | إضافة وتعديل وحذف في معاملة واحدة | {layer}/applyEdits |
| get_user_details | تفاصيل مستخدم: الدور والصلاحيات والتخزين | /community/users/{username} |
| create_group | إنشاء مجموعة | /community/createGroup |
| invite_to_group | دعوة أعضاء لمجموعة | /community/groups/{id}/invite |
| update_item | تعديل خصائص item: عنوان ووصف ووسوم ومشاركة وشروط استخدام (بدون data) | /content/users/{owner}/items/{id}/update |
| delete_item | حذف item | /content/users/{owner}/items/{id}/delete |
| share_item | مشاركة أو إلغاء مشاركة item | /content/users/{owner}/items/{id}/share |
| get_item_data | قراءة JSON أو محتوى item | /content/items/{id}/data |
| get_item_thumbnail | تنزيل صورة item المصغرة | /content/items/{id}/info/thumbnail/{name} |
| upload_item | رفع ملف كـ item جديد | /content/users/{owner}/addItem |
| publish_from_item | نشر item مرفوع كخدمة hosted | /content/users/{owner}/publish |
| create_service | إنشاء خدمة hosted فاضية | /content/users/{owner}/createService |
| execute_gp_task | تنفيذ مهمة GP متزامنة | {GPServer}/{task}/execute |
| submit_gp_job | إرسال مهمة GP غير متزامنة | {GPServer}/{task}/submitJob |
| get_gp_job_status | متابعة حالة مهمة GP | {GPServer}/jobs/{jobId} |
| portal_system_info | بيانات نظام البورتال والإصدار (أدمن) | /portaladmin |
| list_licenses | تراخيص البورتال وتوزيعها (أدمن) | /portaladmin/license |
| portal_usage | إحصاءات استخدام البورتال (أدمن) | /portaladmin/portalusage |
| batch_delete_items | حذف عدة items | تكرار على /content/users/{owner}/items/{id}/delete |
| batch_share_items | مشاركة عدة items بنفس الإعدادات | تكرار على /content/users/{owner}/items/{id}/share |
| batch_update_items | تعديل خصائص عدة items | تكرار على /content/users/{owner}/items/{id}/update |
| export_map_image | تصدير صورة من MapServer أو FeatureServer | {service}/export |
| explore_item_relationships | علاقات item في الاتجاهين | /content/items/{id}/relatedItems و /content/items/{id}/dependencies |
| audit_group_members | تدقيق أعضاء مجموعة بأدوارهم | /community/groups/{id}/users |
| scan_service_dependencies | كل items التي تعتمد على خدمة معينة | /search ثم فحص بيانات كل item |
| analyze_item_impact | تحليل أثر حذف أو تعديل item | تجميع لعدة REST |
| get_usage_analytics | تحليلات استخدام موسعة لكل مستخدم | /portaladmin/portalusage |
| list_webhooks | قائمة webhooks المؤسسة | /portals/self/webhooks |
| create_webhook | إنشاء webhook | /portals/self/webhooks/add |
| update_webhook | تعديل webhook | /portals/self/webhooks/{id}/update |
| delete_webhook | حذف webhook | /portals/self/webhooks/{id}/delete |
| test_webhook | إرسال حمولة تجريبية لـ webhook | /portals/self/webhooks/{id}/test |
| query_logs | استعلام سجلات البورتال (أدمن) | /portals/self/logs/query |
| clean_logs | حذف سجلات أقدم من تاريخ | /portals/self/logs/clean |
| get_org_settings | قراءة إعدادات المؤسسة | /portals/self |
| update_org_settings | تعديل إعدادات المؤسسة (أدمن) | /portals/self/update |
| create_folder | إنشاء مجلد محتوى | /content/users/{owner}/createFolder |
| list_folders | عرض مجلدات مستخدم | /content/users/{owner} |
| delete_folder | حذف مجلد وكل ما فيه | /content/users/{owner}/{folderId}/delete |
| update_group | تعديل مجموعة | /community/groups/{id}/update |
| delete_group | حذف مجموعة | /community/groups/{id}/delete |
| remove_from_group | إزالة أعضاء من مجموعة | /community/groups/{id}/removeUsers |
| list_group_users | قائمة أعضاء مجموعة | /community/groups/{id}/users |
| search_users | بحث عن مستخدمين | /portals/self/users |
| scan_broken_references | فحص روابط خدمات مكسورة في web map أو مجموعة | قراءة item data ثم فحص كل خدمة |
| find_stale_items | items قديمة لم تُستخدم أو تُعدّل | /search |
| export_group_content | تصدير محتوى مجموعة كحزمة epk | /content/groups/{id}/export |
| import_group_content | استيراد حزمة epk لمجموعة | /content/groups/{id}/import |
| list_collaborations | قائمة تعاونات البورتال (أدمن) | /portals/self/collaborations |
| get_collaboration | تفاصيل تعاون | /portals/self/collaborations/{id} |
| sync_collaboration | مزامنة مساحة تعاون | /portals/self/collaborations/{id}/workspaces/{ws}/sync |
| list_roles | قائمة أدوار المؤسسة | /portals/self/roles |
| get_role_privileges | صلاحيات دور معين | /portals/self/roles/{id}/privileges |
| list_scheduled_tasks | مهام مجدولة في المؤسسة (أدمن) | /portals/self/allScheduledTasks |
| get_user_scheduled_tasks | مهام مجدولة لمستخدم | /portals/self/allScheduledTasks |
| bulk_reassign_ownership | نقل كل محتوى مستخدم لمستخدم آخر | /content/users/{owner}/transfer |
| portal_inventory | جرد المحتوى: أنواع ومالكين ومشاركة وأعمار | تجميع من /search |
| offboard_user | خطوات إخراج مستخدم: نقل محتواه وإزالته من المجموعات | تجميع لعدة REST |

## 3. التكرار بين الاثنين والاسم الموحّد المقترح

| الاسم هنا | الاسم في المشروع التاني | الوظيفة | الاسم الموحّد |
|---|---|---|---|
| portal_whoami | connect_portal | مين المتصل والاتصال | portal_whoami |
| portal_search | search_content | البحث في المحتوى | portal_search |
| portal_item action=get | get_item_details | بيانات item الوصفية | portal_item_get |
| portal_item action=data | get_item_data | قراءة JSON العنصر | portal_item_data |
| portal_item action=update | update_item | تعديل خصائص item | portal_item_update |
| portal_item action=delete | delete_item | حذف item | portal_item_delete |
| portal_share | share_item | المشاركة | portal_share |
| portal_folders | list_folders و create_folder و delete_folder | إدارة المجلدات | portal_folders |
| portal_layer_schema | describe_layer | مخطط الطبقة | portal_layer_describe |
| portal_layer_query | query_features | استعلام الصفوف | portal_layer_query |
| portal_layer_edit | add_features و update_features و delete_features و apply_edits_batch | تعديل الميزات | portal_layer_edit |
| portal_publish | upload_item و publish_from_item | رفع ونشر طبقة | portal_publish |
| portal_item action=thumbnail | get_item_thumbnail | صورة العنصر | portal_item_thumbnail |
| portal_item action=move | move_items و bulk_reassign_ownership | نقل الملكية | portal_item_move |
| portal_groups | create_group و update_group و delete_group و list_group_users و invite_to_group و remove_from_group | إدارة المجموعات | portal_groups |
| portal_audit | portal_health و check_service_health | فحص الصحة | portal_health |
| portal_batch | batch_delete_items و batch_share_items و batch_update_items | عمليات جماعية | portal_batch |
| portal_audit | portal_usage و get_usage_analytics | تحليلات الاستخدام | portal_audit |
| لا يوجد | list_users و get_user_details و search_users | إدارة المستخدمين | portal_users |
| لا يوجد | clone_item | نسخ item | portal_item_clone |
| لا يوجد | execute_gp_task و submit_gp_job و get_gp_job_status و get_gp_task_info | geoprocessing | portal_gp |
| لا يوجد | webhooks و logs و roles و collaborations و scheduled tasks و licenses و org settings | إدارة بورتال | portal_admin |

ملاحظة: تكرار الوظيفة مش تكرار الكود. النسخة دي أنضف في التقاط الأخطاء (envelope موحد وحد للميزانية لكل استدعاء)، ونسخة المشروع التاني أوسع في أدوات الإدارة.

## 4. اللي في المشروع التاني بس وبيضيف قدرة حقيقية (مرتب بالأهمية لشغل الداشبوردات وExB)

| الأداة | القيمة الفعلية | الأهمية |
|---|---|---|
| get_item_data | قراءة JSON الداشبورد أو تطبيق ExB قبل التعديل وبعده. من غيرها مفيش طريقة تتحقق إن اللي كتبته صح | حرجة |
| clone_item | نسخ template. بتشتغل تمام للداشبورد (بياناته كلها في item data) وناقصة للـ ExB لأن الكود مابيعملش resources خالص | حرجة |
| describe_layer و query_features | تغذية الويدجتس: الحقول والقيم والإحصاءات اللي الداشبورد هيقرأها | عالية |
| upload_item و publish_from_item | تجهيز طبقات البيانات قبل بناء التطبيق | عالية |
| explore_item_relationships و scan_service_dependencies و analyze_item_impact | قبل ما تبدّل مصدر بيانات أو تحذف item، تعرف مين هيقع | عالية |
| batch_update_items و batch_share_items | تعديل ومشاركة مجموعة نسخ مرة واحدة | متوسطة |
| create_folder و list_folders و move_items | تنظيم مخرجات كل برومبت في مجلد | متوسطة |
| get_item_thumbnail | صورة مصغرة للـ item | منخفضة |
| find_stale_items و scan_broken_references و portal_inventory | تدقيق المحتوى القديم والمكسور | منخفضة |
| أدوات GP الأربعة | تحضير بيانات بمعالجة مكانية | منخفضة |
| webhooks و logs و roles و collaborations و scheduled tasks و licenses و org settings | إدارة بورتال، مالهاش علاقة بالداشبوردات | صفر |

## 5. اللي في السيرفر ده بس

| الأداة | القيمة | الأهمية |
|---|---|---|
| portal_app | بناء Dashboard و Experience Builder و Instant Apps و StoryMaps و Survey123 و Field Maps و QuickCapture و Hub من وصف. دي القدرة اللي مفيش في المشروع التاني ولا في MCP الرسمي | الأهم |
| portal_rest | أي طلب REST بتوكن المستخدم، GET أو POST مع ملف. دي الباب الخلفي اللي يخليك تكتب item data أو resource حتى لو الأداة الجاهزة ناقصة | عالية |
| portal_map | إنشاء وتعديل web maps بكود، وهو الأساس اللي الداشبورد وExB بيقروا منه | عالية |
| portal_item | action متعددة: قراءة وتحديث ونقل وحماية وحذف وتصدير وتتبع حالة التصدير | متوسطة |
| portal_layer_edit و portal_layer_schema | تعديل الميزات وإنشاء خدمة فاضية | متوسطة |
| portal_arcade | تعبيرات Arcade جاهزة ومتحققة على الحقول، مفيدة للنوافذ المنبثقة والتسميات | منخفضة |
| portal_geometry | حسابات هندسية بدون credits | منخفضة |
| portal_audit و portal_solutions | تدقيق قراءة فقط وكتالوج Solutions | منخفضة |
| portal_batch | حتى 10 استدعاءات في طلب واحد | منخفضة |

أهم نقطة تقنية هنا، ومستخرجة من تعليق في src/tools/shared/items.ts: إرسال الـ resource كـ text بيخلي ArcGIS يعمل تنقية له كأنه HTML فيكسر JSON، وده اللي بيطلع ExB ما بيفتحش. الحل المستخدم هنا: رفع الملف كـ multipart على /addResources. ودي بالظبط الحاجة الناقصة في المشروع التاني.

## 6. القايمة النهائية المقترحة (31 أداة)

| الأداة الموحّدة | الوظيفة | المسار الأساسي |
|---|---|---|
| portal_whoami | مين المتصل وإيه صلاحياته | community/self |
| portal_search | بحث في المحتوى | search |
| portal_item_get | بيانات item الوصفية | content/items/{id} |
| portal_item_data_get | قراءة JSON العنصر | content/items/{id}/data |
| portal_item_create | إنشاء item بأي نوع مع text وresources | content/users/{u}/addItem |
| portal_item_update | تعديل خصائص item | content/users/{u}/items/{id}/update |
| portal_item_data_update | كتابة JSON العنصر (الجديد) | content/users/{u}/items/{id}/update مع text |
| portal_item_resources | قراءة وإضافة وحذف resources للعنصر (الجديد) | content/users/{u}/items/{id}/addResources |
| portal_item_delete | حذف item | content/users/{u}/items/{id}/delete |
| portal_item_clone | نسخ item مع data وresources | addItem ثم addResources |
| portal_item_move | نقل الملكية | content/users/{u}/transfer |
| portal_item_thumbnail | صورة العنصر | content/items/{id}/info/thumbnail |
| portal_share | مشاركة مع مؤسسة أو مجموعات أو العامة | content/items/{id}/groups |
| portal_folders | إدارة المجلدات | content/users/{u}/createFolder |
| portal_layer_describe | مخطط الطبقة | {layer}?f=json |
| portal_layer_query | استعلام الصفوف والإحصاءات | {layer}/query |
| portal_layer_edit | إضافة وتعديل وحذف الميزات | {layer}/applyEdits |
| portal_publish | رفع ونشر طبقة hosted | content/users/{u}/publish |
| portal_map | إنشاء وتعديل web maps | addItem ثم items/{id}/update |
| portal_app | بناء التطبيقات: dashboard وexb وغيرها | addItem وaddResources |
| portal_app_guide | دليل الأنواع والقوالب قبل البناء | محلي |
| portal_arcade | تعبيرات Arcade | content/items/{id}/data |
| portal_geocode | جيوكود وعكسي | {geocoder}/findAddressCandidates |
| portal_geometry | حسابات هندسية محلية | بدون REST |
| portal_groups | إدارة المجموعات | community/groups |
| portal_users | إدارة المستخدمين | portals/self/users |
| portal_gp | تشغيل geoprocessing ومتابعته | {GPServer}/{task}/submitJob |
| portal_dependencies | التبعيات وأثر الحذف | content/items/{id}/dependencies |
| portal_audit | تدقيق وصحة واستخدام | search و portals/self و portaladmin/portalusage |
| portal_rest | أي طلب REST | {portal}/sharing/rest/{path} |
| portal_batch | عمليات جماعية | تجميع |

الأدوات الجديدة اللي مفيش عند حد: portal_item_create و portal_item_data_update و portal_item_resources. التلاتة دول هما اللي بيخلوا أي wrapper ينفع يبني داشبورد أو ExB ويكتب الكونفيج في المكانين الصح.

## 7. الفجوات المشتركة بعد الاتحاد

- مفيش أداة first-class للـ item resources في المشروع التاني، وفي السيرفر ده موجودة كدالة داخلية فقط (addResource) مش كأداة مستقلة.

- مفيش عند أي واحد رفع config.json لـ ExB مع remap للمصادر زي WebExperience.upload في ArcGIS API for Python. الحل: تنفيذ الأداة دي على Python مش TypeScript.

- مفيش تعديل على مستوى الويدجت في داشبورد موجود (إضافة ويدجت أو تغيير مؤشر جوه JSON). لازم يتكتب كود بيعدل desktopView.widgets وlayout.rootElement.

- ولا واحد بيلمس مستخدم أو كلمة سر، الاتنين بيعتمدوا على توكن أو OAuth، وده صح.

ملاحظة على الدقة: الأسماء والأوصاف مأخوذة من تعريف كل أداة في الكود. المسارات مأخوذة من نص الطلب داخل نفس الكود، وفي حالتين (export_map_image و portal_gp) الكود بيبني المسار من رابط الخدمة نفسه فمكتوب هنا بصيغته القياسية.
