# Apertura de cuentas Meta en Vision Line (BlueFocus)

Fuente: guía "Meta 开户说明" (Feishu de BlueFocus), leída el 2026-11-24. Portal: https://akms.bluemediagroup.cn/ (usuario `contacto@marketingconholistic.com`).

## Flujo

1. Vision Line → 开户管理 → 开户申请 → tarjeta **Facebook** → botón 开户申请. Abre el formulario OE de Meta (FACEBOOK | BlueVision).
2. **Login**: pide **número de celular chino** ("输入你的中国手机号") para crear la cuenta. Si da error, probar otro número.
3. **Información de la empresa** (输入公司信息):
   - Tipo de industria (行业类型).
   - **Licencia comercial china** (营业执照), imagen nítida.
   - **Código unificado de crédito social** (统一社会信用代码), idéntico a la licencia.
   - Nombre de la empresa, idéntico a la licencia. Nombre en inglés (opcional).
   - Correo de la empresa, la misma entidad.
   - Dirección registrada, idéntica a la licencia. Código postal y ciudad en inglés.
   - Web oficial de la empresa.
   - Documentos de apoyo (opcional): capturas de la tienda online, comunicados.
4. **Detalle de cuentas** (添加账户详情):
   - Máximo **3 cuentas, 3 links y 3 páginas por solicitud** (otra parte de la guía dice hasta 5 cuentas).
   - **BM de la empresa**: elegir uno o crear nuevo.
   - Nombre de cada cuenta + zona horaria. Una fila = una cuenta.
   - **Link de la landing** que se va a promocionar. Meta lo revisa automáticamente: si el link no funciona, rechaza la solicitud.
   - **Página de Facebook**: existente o nueva, con nombre igual al dominio o marca promocionada.
   - App de Facebook: opcional (no aplica a e-commerce).
   - Agencia de planificación (广告策划经销商): **No**.
5. Revisar y enviar. La agencia oficial aparece como "bluefocus".

6. Al enviar, Meta da un **Request ID**. Luego, en Vision Line:
   1. 开户管理 → Facebook开户 → 获取开户申请.
   2. Pegar el Request ID (pueden ser varios) → 查询 → 保存到列表.
   3. Marcarlo en la lista → 提交 (confirmar).
   4. Esperar la revisión: **BF审核** (BlueFocus) → **FB审核** (Meta) → 已开户 (cuenta abierta).
   5. Si lo rechazan, el motivo se ve al pasar el mouse sobre el estado. Las cuentas abiertas se ven en "详情".
   - El Request ID también se puede enviar por API (`user_open/fb_list`, POST `request_id`).
   - Para abrir más cuentas después: botón verde "创建广告账户" en la página de Meta.

## Requisitos (sección 3 de la guía)

- Antes de empezar, tener: **perfil personal de Facebook, BM ID, página y link del producto**.
- Máximo 5 cuentas por solicitud. En e-commerce, **máximo 7 cuentas por empresa** (coincide con la licencia de 7).
- **"必须使用大陆主体营业执照提交开户": obligatorio usar la licencia comercial de una empresa de China continental.** Los datos se verifican contra gsxt.gov.cn.
- Si el BM ya está verificado, la empresa verificada debe ser la misma que abre la cuenta.

## Motivos de rechazo comunes (sección 4)

- Página no publicada o perfil personal con problemas.
- Datos que no coinciden con la licencia: nombre, dirección o código; todo en chino.
- Tipo de negocio de la web distinto al giro de la licencia.
- **Página, web y empresa sin la misma marca** (nombre y logo). Este es el más común.
- La web menciona otra empresa: hay que probar la relación entre ambas.
- Página incompleta: sin seguidores reales ni posts, o con bio sin web y correo.
- Piden captura del panel de la tienda (nombre, URL, fecha y hora visibles).
- Link caído o bloqueado por país.
- Apps de citas: prohibidas.
- Empresa, BM o app con demasiadas infracciones: hay que cambiar de BM o de empresa.
- Página o web ya usadas por otro anunciante.
- Límite de cuentas alcanzado.
- "Poor User Experience": algo no cumple (perfil, licencia, página o web) y Meta no dice qué.
- (4.3) Meta **rechaza automáticamente** las solicitudes OE de baja calidad. Ejemplo: "tu empresa tiene demasiadas cuentas suspendidas y no puede abrir cuentas nuevas".
- (4.3) Meta valida **automáticamente** la web oficial y el link promocionado. Si alguno no es válido, sale el error "这不是有效的官方网址 / 可推广网址" y no deja continuar.

## Entidad china (resuelto 2026-11-24)

Tenemos licencia comercial china (营业执照):
- Empresa: **义乌灏励提文化传媒有限公司** (Yiwu). Tipo: 有限责任公司(外国自然人独资), es decir SRL de capital 100% extranjero.
- Código de crédito social: `91330782MAKQ6R5A77`. Fecha de registro: 2026-10-12.
- Representante legal: MINAS NUNEZ VICTOR JULIAN.
- Domicilio: 浙江省金华市义乌市稠城街道篁园路112号8楼805室.
- Giro: incluye 广告设计、代理, 数字广告发布, 市场营销策划 y 品牌管理.

Pendiente para el formulario:
- **Celular chino.**
- **Correo** de la empresa.
- **Web oficial** de la empresa china.
- Confirmar que aparece "存续" (activa) en gsxt.gov.cn. Las empresas recién registradas a veces tardan en aparecer.

Riesgo: Meta exige que la página, la web y la empresa tengan la misma marca, y que el tipo de web coincida con el giro de la licencia. Una agencia que abre cuentas para tiendas de varios clientes choca con esa regla. Preguntarle a Lodri cómo lo manejan otros clientes que son agencias.

## Cuentas baneadas (respuesta de Lodri, 2026-11-24)

- **Saldo:** el que queda en una cuenta baneada se puede pasar a otra cuenta publicitaria. Hay que avisarles cuanto antes; el reembolso es rápido, pero no dieron un plazo en días.
- **Costo:** no cobran multa ni cargo por cuenta baneada, pero la cuenta cuenta para el cupo: si se banea 1 de 7, quedan 6.
- **Apelación:** se apela directo con Meta. BlueFocus **no da cuenta de reemplazo**: hay que abrir una nueva con el cupo que quede.
- Recomiendan anunciar solo productos legales y garantizados.

## Marca y web oficial (respuesta de Lodri, 2026-11-25)

- **Marca:** la solicitud pasa la revisión de Meta con nuestra licencia, y después la cuenta se puede usar con la web de un cliente (otra tienda).
- **Web oficial de la empresa china:** por ahora no hace falta.
- Ofrecen ayuda para lanzar el primer anuncio en Meta.

## Verificación Alipay (aviso de Lodri, 2026-11-26)

- Desde noviembre de 2026, toda cuenta nueva abierta con el OE Tool necesita verificación de empresa con Alipay. Es el paso "Verify" del formulario.
- Algunas cuentas existentes marcadas por Meta, por ejemplo las suspendidas, también pueden tener que verificarse.
- Hay que usar el **Alipay propio de la empresa**, con los datos de la licencia comercial. Piden los datos del **representante legal** y su **reconocimiento facial en Alipay**.
- Guía "Alipay Verification Process.pdf": piden el nombre y el número de documento del representante legal, que luego escanea un QR con **su Alipay personal** y hace el reconocimiento facial. No hace falta un Alipay de empresa.
- **"This verification only accepts mainland China ID"**: no aceptan pasaporte. Nuestro representante legal es extranjero.
- La guía muestra un botón **跳过 (saltar)**, pero en nuestro formulario (2026-11-26) no aparece: solo están Previous e Iniciar verificación. El tipo de documento está fijo en Mainland China ID. **Bloqueado** hasta que Lodri diga qué hacer cuando el representante legal es extranjero.
- Respuesta de Lodri (2026-11-26): es una regla de Meta, no de BlueFocus, y TikTok y Snapchat no la tienen. Solo acepta DNI chino. BlueFocus **no puede abrir las cuentas por su lado**: tiene que hacerlo el anunciante. A sus otros clientes les pasa lo mismo. Sugieren que Victor tramite un documento de identidad chino.
- Opciones: (1) cambiar el representante legal a una persona de confianza con DNI chino; (2) usar otra empresa china cuyo representante legal sea chino; (3) que Victor saque la tarjeta de residencia permanente (五星卡), que es lento e incierto.
