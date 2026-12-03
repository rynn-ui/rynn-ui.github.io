---
name: keyflow-create-effects
description: >
  Guide and operational procedure for creating and adding new visual effects and
  GLSL fragment shaders into the KeyFlow / Keyflaw Android app. Covers GLSL shader
  authoring, UI parameter slider configuration, smali metadata registration (jw0/wi2),
  category catalog injection, UI styling, and build verification.
---

# KeyFlow / Keyflaw Effect Creation Skill

This skill provides the complete end-to-end procedure for authoring, wiring, and registering new visual effects into KeyFlow / Keyflaw (`com.ryn.keyflaw`).

---

## 1. System Architecture

In KeyFlow / Keyflaw, video effects run natively on the GPU via **OpenGL ES Fragment Shaders** rendered across frame textures. They are represented in Dalvik/Smali by high-level metadata models that define user controls, parameter bindings, and GLSL code.

```
┌────────────────────────────────────────────────────────┐
│ UI Layer (Jetpack Compose Timeline & Effect Picker)   │
└──────────────────────────┬─────────────────────────────┘
                           │ reads
┌──────────────────────────▼─────────────────────────────┐
│ Category Catalogs (si0.smali, cb2.smali, bn0.smali...) │
└──────────────────────────┬─────────────────────────────┘
                           │ contains list of
┌──────────────────────────▼─────────────────────────────┐
│ Effect Definition Model: Ljw0;                        │
│  ├── ID (e.g. "vignette")                              │
│  ├── Display Name (e.g. "Vignette")                    │
│  ├── Category (e.g. "Color", "Distorsi", "Stylize")   │
│  ├── Parameter Sliders: List<Lwi2;>                   │
│  │    └── (name, label, default, min, max)            │
│  └── GLSL Fragment Shader: Ldw0;                      │
│       └── Source with %P% and %FN% placeholders       │
└──────────────────────────┬─────────────────────────────┘
                           │ compiles & executes on GPU
┌──────────────────────────▼─────────────────────────────┐
│ OpenGL ES 2.0 / 3.0 Rendering Engine                  │
└────────────────────────────────────────────────────────┘
```

> [!IMPORTANT]
> **All Keyflaw Effects are Automatically Free & Unlocked:**
> In Keyflaw, all upstream Google Play licensing gates (`er2.smali`, `yy0.smali`, `jw0.r`, `wo1.smali`, `ik1.smali`) have been neutralized. Any new effect registered in the catalog is automatically 100% unlocked, without badges, and exports cleanly without server checks or watermarks.

---

## 2. Core Model Specifications

### 2.1 Slider Control (`Lwi2;`)
Defines an adjustable slider in the bottom sheet editor:
* **Constructor**:
  `wi2.<init>(id: String, label: String, default: Float, min: Float, max: Float, scale: Float, ...)`
* **Example instantiation in smali**:
  ```smali
  new-instance v0, Lwi2;
  const-string v1, "amount"           # Parameter uniform ID
  const-string v2, "Amount"           # UI slider label
  const/high16 v3, 0x3f000000         # Default: 0.5f
  const/4 v4, 0x0                     # Min: 0.0f
  const/high16 v5, 0x3f800000         # Max: 1.0f
  const/high16 v6, 0x447a0000         # Step scale: 1000.0f
  const/4 v7, 0x0
  const/4 v8, 0x0
  const/4 v9, 0x0
  const/4 v10, 0x1
  const/16 v11, 0x1c0
  invoke-direct/range {v0 .. v11}, Lwi2;-><init>(Ljava/lang/String;Ljava/lang/String;FFFFLxi2;Ljava/lang/String;Ljava/util/List;II)V
  ```

### 2.2 Shader Wrapper (`Ldw0;`)
Holds the GLSL source code:
* **Uniform naming convention**: Any slider parameter `amount` must be declared as `uniform float %P%Amount;` (capitalized).
* **Function naming convention**: The main entry or warp function must use `%FN%`.

### 2.3 Effect Model (`Ljw0;`)
Combines ID, labels, parameters, and shaders:
* **Field `r:Z`**: Free-access flag (set to `0` or `false` in Keyflaw; neutralized globally).

---

## 3. End-to-End Procedure: Adding a New Effect

### Step 1: Write the GLSL Fragment Shader

Choose whether the effect is a **Warp / UV Distortion** or a **Pixel / Color Transformation**:

#### Type A: UV Warp / Distortion (e.g. Lens, Squeeze, Wave)
```glsl
uniform float %P%Strength;
uniform float %P%Frequency;

vec2 %FN%(vec2 uv) {
    if (%P%Strength == 0.0) return uv;
    vec2 p = uv - vec2(0.5);
    float d = length(p);
    p += normalize(p) * sin(d * %P%Frequency) * (%P%Strength * 0.1);
    return p + vec2(0.5);
}
```

#### Type B: Color / Pixel Filter (e.g. Vignette, Invert, Tint)
```glsl
uniform float %P%Radius;
uniform float %P%Darkness;

vec4 %FN%(sampler2D source, vec2 uv) {
    vec4 col = texture2D(source, uv);
    float dist = distance(uv, vec2(0.5));
    float vig = smoothstep(%P%Radius, %P%Radius - 0.4, dist);
    col.rgb = mix(col.rgb * (1.0 - %P%Darkness), col.rgb, vig);
    return col;
}
```

---

### Step 2: Create or Update an Effect Smali Class

You can either create a dedicated helper class or add your definition to existing classes (e.g. `mj3.smali`).

#### Ready-to-use Smali Template (`CustomVignetteEffect.smali`)
Save inside `keyflow-1.2.1/working/smali/com/ryn/keyflaw/effects/VignetteEffect.smali`:

```smali
.class public abstract Lcom/ryn/keyflaw/effects/VignetteEffect;
.super Ljava/lang/Object;
.source "VignetteEffect.smali"

# static fields
.field public static final a:Ljw0;

# direct methods
.method static constructor <clinit>()V
    .locals 20

    # 1. Slider: Darkness (0.0 to 1.0, default 0.5)
    new-instance v0, Lwi2;
    const-string v1, "darkness"
    const-string v2, "Darkness"
    const/high16 v3, 0x3f000000    # 0.5f
    const/4 v4, 0x0               # 0.0f
    const/high16 v5, 0x3f800000    # 1.0f
    const/high16 v6, 0x447a0000    # 1000.0f
    const/4 v7, 0x0
    const/4 v8, 0x0
    const/4 v9, 0x0
    const/4 v10, 0x1
    const/16 v11, 0x1c0
    invoke-direct/range {v0 .. v11}, Lwi2;-><init>(Ljava/lang/String;Ljava/lang/String;FFFFLxi2;Ljava/lang/String;Ljava/util/List;II)V

    # 2. Bundle parameters into a List
    filled-new-array {v0}, [Lwi2;
    move-result-object v0
    invoke-static {v0}, Lgz;->H([Ljava/lang/Object;)Ljava/util/List;
    move-result-object v5

    # 3. Default parameter values Map
    const/high16 v0, 0x3f000000
    invoke-static {v0}, Ljava/lang/Float;->valueOf(F)Ljava/lang/Float;
    move-result-object v0
    const-string v1, "darkness"
    invoke-static {v1, v0}, Ljava/util/Collections;->singletonMap(Ljava/lang/Object;Ljava/lang/Object;)Ljava/util/Map;
    move-result-object v7

    # 4. GLSL shader definition
    new-instance v0, Ldw0;
    const-string v1, "\n        uniform float %P%Darkness;\n\n        vec4 %FN%(sampler2D source, vec2 uv) {\n            vec4 col = texture2D(source, uv);\n            float d = distance(uv, vec2(0.5));\n            col.rgb *= clamp(1.0 - d * %P%Darkness, 0.0, 1.0);\n            return col;\n        }\n    "
    const/4 v2, 0x0
    const/4 v3, 0x6
    const/4 v4, 0x0
    invoke-direct {v0, v1, v4, v2, v3}, Ldw0;-><init>(Ljava/lang/String;FLjava/lang/Integer;I)V

    invoke-static {v0}, Lgz;->G(Ljava/lang/Object;)Ljava/util/List;
    move-result-object v6

    # 5. Instantiate jw0 metadata model
    new-instance v1, Ljw0;
    const-string v2, "vignette"       # ID
    const-string v3, "Vignette"       # UI Name
    const-string v4, "Stylize"        # Category
    const/4 v8, 0x0
    const/4 v9, 0x0
    const/4 v10, 0x0
    const/4 v11, 0x0
    const/4 v12, 0x0
    const/4 v13, 0x0
    const/4 v14, 0x0
    const/4 v15, 0x0
    const/16 v16, 0x0
    const/16 v17, 0x0
    const-string v18, ""
    const v19, 0xbfd40
    invoke-direct/range {v1 .. v19}, Ljw0;-><init>(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/util/List;Ljava/util/List;Ljava/util/Map;Lqu3;FLld2;Ljava/util/List;Ljava/util/List;Lhj0;Ljava/util/List;Lik1;Liw0;Ljava/util/List;Ljava/lang/String;I)V

    sput-object v1, Lcom/ryn/keyflaw/effects/VignetteEffect;->a:Ljw0;
    return-void
.end method
```

---

### Step 3: Register in the In-App Category Catalog

Open the category holder in `keyflow-1.2.1/working/smali/`:
* `si0.smali`: Distorsi / Warps
* `cb2.smali`: Color / Adjustments
* `bn0.smali`: Blur / Focus
* `bw2.smali`: Light / Flare

In the chosen category class (e.g. `si0.smali` line ~1376):
1. Expand the local registers `.locals` if necessary.
2. Load your new static field:
   ```smali
   sget-object v15, Lcom/ryn/keyflaw/effects/VignetteEffect;->a:Ljw0;
   ```
3. Expand `filled-new-array` to include the new register:
   ```smali
   filled-new-array/range {v7 .. v15}, [Ljw0;
   move-result-object v0
   invoke-static {v0}, Lgz;->H([Ljava/lang/Object;)Ljava/util/List;
   sput-object v0, Lsi0;->a:Ljava/util/List;
   ```

---

### Step 4 (Optional): Add Icon and Accent Color

1. **Vector Icon (`i84.smali`)**:
   Locate the effect switch in `i84.smali` (`:sswitch_data_0`). Add your ID string (`"vignette"`) and return any Material icon instance (e.g., `Lvy3;->H()` or `Lsm1;->t`). If omitted, Keyflow automatically displays the default effect icon.
2. **Card Accent Color (`mp1.smali`)**:
   Locate `:sswitch_data_0` in `mp1.smali`. Match `"vignette"` and return an ARGB hex color (e.g., `0xff4169e1` for Royal Blue). If omitted, the default theme accent is applied.

---

### Step 5: Build and Verify

Execute the 1-click build:
```powershell
cd "D:\programming work\keyflaw\keyflow-1.2.1"
python build_release.py
```

Verify in logcat upon launching and applying the effect in the timeline:
```powershell
adb logcat -s "Keyflaw" "Keyflow" "DEBUG" "AndroidRuntime"
```

---

## 4. Best Practices & Pitfalls

1. **Avoid High Precision Assumptions in Shaders**:
   Mobile GPUs (Mali, Adreno) may execute shaders in `mediump` precision. Avoid `sin()`/`cos()` hash algorithms that accumulate rounding artifacts; use fractional multiplies (`fract()`).
2. **Protect Against Division by Zero**:
   Always clamp denominators using `max(val, 1e-4)` or `max(val, 0.001)`. Zero division on Adreno GPUs produces visual black frame artifacts.
3. **Register Window in Dalvik**:
   When passing many arguments in Smali (`invoke-direct/range` or `filled-new-array/range`), registers must be **strictly sequential** (e.g. `v7 .. v15`).
4. **Unique Parameter Prefixes**:
   Never hardcode parameter uniform names directly without `%P%`. Keyflow stacks multiple effects into a single composite shader pass at render time, and `%P%` guarantees name isolation.
