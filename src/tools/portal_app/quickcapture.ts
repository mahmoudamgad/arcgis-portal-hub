/**
 * ArcGIS QuickCapture projects: big buttons that each add a feature with its attributes already filled in. Everything
 * here is shaped like 60 public projects read from ArcGIS Online in 2026-12 (33 of them version 1.13 or later):
 * - The item: type "QuickCapture Project", typeKeywords QuickCapture + QuickCapture Project, tag QuickCapture, and no
 *   item data. The project itself is the item's resource qc.project.json (button images are resources under images/).
 * - qc.project.json: {basemap, dataSources [{featureServiceItemId, dataSourceId, url (the layer), usage "capture"}],
 *   itemId (the project's own), version / minVersion, preferences, templateGroups [{label, columns, templates}],
 *   tracking, userInputs, arcadeExpressions, notificationsInfo}. A template is a button: cameraInfo, captureInfo
 *   {dataSourceId, type (the layer's geometry), continuous...}, displayInfo (label, shape, size, colours) and
 *   fieldInfos, one per field: a fixed value, a ${variable} of the device (GNSS fields), ${userInput:NNN} for what the
 *   user is asked, or null.
 * The keys and their values are the ones version 1.25.0 projects carry, with the most common value of each.
 */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { itemCard } from "../shared/format";
import {
  addItem,
  addResource,
  orRemove,
  requireItemOfType,
} from "../shared/items";
import { base, requireAllowed, serviceLayers } from "../shared/lookup";
import { color, lightness } from "./dashboard-layout";
import type { AppArgs } from "./types";

export const QC_VERSION = "1.25.0";
export const QC_MIN_VERSION = "1.13.356";
export const MAX_BUTTONS = 48;

/** The GNSS metadata fields QuickCapture fills by itself, and the device variable each takes (as real projects map them). */
export const DEVICE_VARIABLES: Record<string, string> = {
  esrignss_speed: "${speedKPH}",
  esrignss_direction: "${direction}",
  esrisnsr_azimuth: "${azimuth}",
  esrignss_positionsourcetype: "${positionSourceType}",
  esrignss_receiver: "${sensorName}",
  esrignss_h_rms: "${horizontalAccuracy}",
  esrignss_v_rms: "${verticalAccuracy}",
  esrignss_latitude: "${latitude}",
  esrignss_longitude: "${longitude}",
  esrignss_altitude: "${altitude}",
  esrignss_pdop: "${pdop}",
  esrignss_hdop: "${hdop}",
  esrignss_vdop: "${vdop}",
  esrignss_fixtype: "${fixType}",
  esrignss_correctionage: "${differentialAge}",
  esrignss_stationid: "${referenceStationId}",
  esrignss_numsats: "${satellitesInUse}",
  esrignss_fixdatetime: "${captureTime}",
  esrignss_avg_h_rms: "${horizontalAccuracy}",
  esrignss_avg_v_rms: "${verticalAccuracy}",
};

const GEOMETRIES = new Set([
  "esriGeometryPoint",
  "esriGeometryPolyline",
  "esriGeometryPolygon",
]);
const SYSTEM =
  /^(objectid|fid|globalid|shape__?(area|length)|shape|created_(user|date)|last_edited_(user|date)|creationdate|creator|editdate|editor)$/i;
const PALETTE = [
  "#35ac46",
  "#007ac2",
  "#f89927",
  "#d83020",
  "#8e499b",
  "#00a0b0",
  "#edd317",
  "#7f7f7f",
];
const SHAPES = ["rounded", "rectangle"] as const;
const SIZES = ["small", "medium", "large", "xLarge"] as const;
const PHOTO = ["none", "optional", "required"] as const;

export type ButtonSpec = {
  label: string;
  layer?: string | number;
  values?: Record<string, unknown>;
  group?: string;
  color?: string;
  shape?: (typeof SHAPES)[number];
  size?: (typeof SIZES)[number];
  photo?: (typeof PHOTO)[number];
  ask?: string[];
  map_after?: boolean;
};

type QcLayer = { url: string; info: any; dataSourceId: string };
const bad = (message: string) => new ArcGISError(message, "bad_argument");
const uuid = () => crypto.randomUUID();
const oneOf = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  what: string,
  fallback: T,
): T => {
  if (value === undefined || value === null) return fallback;
  if (!allowed.includes(value as T))
    throw bad(`${what} must be ${allowed.join(" | ")}.`);
  return value as T;
};
const fieldNamed = (info: any, name: string) =>
  (info.fields ?? []).find(
    (f: any) => String(f.name).toLowerCase() === String(name).toLowerCase(),
  );

/** What the camera does for a button, as real projects save the three cases. */
export function cameraInfo(photo: ButtonSpec["photo"]) {
  const basics = {
    imageSize: "large",
    captureVideo: false,
    capturePhoto: true,
  };
  if (photo === "required")
    return {
      mode: "manual",
      ...basics,
      required: true,
      maxMedia: 1,
      minMedia: 1,
    };
  if (photo === "optional")
    return {
      mode: "manual",
      ...basics,
      required: false,
      maxMedia: 1,
      minMedia: 0,
    };
  return { mode: "none", ...basics, required: false, maxMedia: 0, minMedia: 0 };
}

/** A question asked when a button is pressed: its answer goes into the field through ${userInput:id}. */
export function userInput(id: string, field: any) {
  const coded: any[] = field.domain?.codedValues ?? [];
  return {
    autoCompleteMaxEntries: 5,
    id,
    label: String(field.alias || field.name),
    fieldType: field.type,
    required: field.nullable === false,
    showEvent: "onEnd",
    domain: {
      allowOther: false,
      dateTime: {
        defaultValue: null,
        displayTime: true,
        maxValue: null,
        minValue: null,
      },
      dynamicList: {
        dataSourceId: null,
        outFields: null,
        where: null,
        whereComponents: null,
        orderByFields: null,
        parameters: null,
        updateMode: null,
      },
      type: coded.length ? "codedValue" : "userDefined",
      name: null,
      inputMask: null,
      multiline: false,
      hint: null,
      codedValues: coded.map((c) => ({ name: String(c.name), code: c.code })),
      range: [],
      showScanner: false,
    },
    mode: "button",
  };
}

/**
 * A button: the layer it adds to, the attribute values it sets, what it asks, and how it looks. Every editable field
 * of the layer gets a fieldInfo, as the designer writes them.
 */
export function button(
  spec: ButtonSpec,
  layer: QcLayer,
  index: number,
  inputIds: Map<string, string>,
) {
  const label = String(spec.label ?? "").trim();
  if (!label) throw bad(`buttons[${index}]: label is required.`);
  const values = new Map<string, unknown>();
  for (const [name, value] of Object.entries(spec.values ?? {})) {
    const f = fieldNamed(layer.info, name);
    if (!f)
      throw bad(
        `buttons[${index}] ("${label}"): '${layer.info.name}' has no field '${name}'.`,
      );
    const coded: any[] | undefined = f.domain?.codedValues;
    if (coded && !coded.some((c) => String(c.code) === String(value))) {
      throw bad(
        `buttons[${index}] ("${label}"): ${f.name} takes ${coded.map((c) => JSON.stringify(c.code)).join(", ")}; got ${JSON.stringify(value)}.`,
      );
    }
    values.set(f.name, value);
  }
  const asked = new Map<string, string>();
  for (const name of spec.ask ?? []) {
    const f = fieldNamed(layer.info, name);
    if (!f)
      throw bad(
        `buttons[${index}] ("${label}"): ask: '${layer.info.name}' has no field '${name}'.`,
      );
    if (values.has(f.name))
      throw bad(
        `buttons[${index}] ("${label}"): ${f.name} is both set by values and asked for.`,
      );
    asked.set(f.name, inputIds.get(`${layer.dataSourceId}|${f.name}`)!);
  }
  const photo = oneOf(spec.photo, PHOTO, `buttons[${index}].photo`, "none");
  if (photo !== "none" && !layer.info.hasAttachments) {
    throw bad(
      `buttons[${index}] ("${label}"): '${layer.info.name}' has no attachments, so it cannot keep photos ` +
        "(portal_layer_schema action=enable_attachments turns them on).",
    );
  }
  const fill =
    spec.color === undefined
      ? PALETTE[index % PALETTE.length]
      : color(spec.color, `buttons[${index}].color`);
  const line = layer.info.geometryType !== "esriGeometryPoint";
  return {
    cameraInfo: cameraInfo(photo),
    // a line or an area is captured by walking it: the button stays on until pressed again
    captureInfo: {
      continuous: line,
      exclusivityGroup: null,
      dataSourceId: layer.dataSourceId,
      inputMode: "locationSensor",
      type: layer.info.geometryType,
      usePhotoXY: false,
      editMap: {
        showAfterCapture: spec.map_after === true,
        title: null,
        hint: null,
      },
    },
    displayInfo: {
      label,
      shape: oneOf(spec.shape, SHAPES, `buttons[${index}].shape`, "rounded"),
      size: oneOf(spec.size, SIZES, `buttons[${index}].size`, "medium"),
      color: fill,
      labelColor: lightness(fill) > 0.6 ? "#333333" : "#ffffff",
      labelFontSize: 14,
      labelFontWeight: "Bold",
      outlineColor: "#333333",
      outlineWidth: 0,
      shadowColor: null,
      image: null,
      mapSymbol: "default",
    },
    fieldInfos: (layer.info.fields ?? [])
      .filter((f: any) => f.editable !== false && !SYSTEM.test(f.name))
      .map((f: any) => ({
        fieldName: f.name,
        value: values.has(f.name)
          ? values.get(f.name)
          : asked.has(f.name)
            ? `\${userInput:${asked.get(f.name)}}`
            : (DEVICE_VARIABLES[String(f.name).toLowerCase()] ?? null),
      })),
    id: uuid(),
    type: "button",
    urlInfo: { url: null },
  };
}

/** The whole project file. */
export function project(opts: {
  itemId: string;
  serviceItemId: string;
  layers: QcLayer[];
  groups: { label: string; columns: number; templates: unknown[] }[];
  userInputs: unknown[];
  adminEmail: string;
  background: string;
  basemapId: string | null;
}) {
  return {
    basemap: opts.basemapId
      ? {
          type: "WebMap",
          itemId: opts.basemapId,
          mapAreas: [],
          required: true,
          useDefaultBasemap: false,
          zoomLevel: null,
        }
      : {
          type: null,
          itemId: null,
          mapAreas: [],
          required: true,
          useDefaultBasemap: true,
          zoomLevel: null,
        },
    dataSources: opts.layers.map((l) => ({
      featureServiceItemId: opts.serviceItemId,
      dataSourceId: l.dataSourceId,
      url: l.url,
      oicItemId: null,
      oiflItemId: null,
      usage: "capture",
    })),
    itemId: opts.itemId,
    minVersion: QC_MIN_VERSION,
    notificationsInfo: { webhooks: [] },
    preferences: {
      allowEditLocation: true,
      splitScreen: false,
      mapLayout: "right",
      backgroundColor: opts.background,
      distanceThreshold: 10,
      excludeNetworkLocations: false,
      horizontalAccuracyError: null,
      horizontalAccuracyWarning: 30,
      undoThreshold: 6,
      adminEmail: opts.adminEmail,
      coordinateNotationFormat: "DD",
      allowExpiredLocations: false,
      excludeLocationsWhenStationary: {
        enabled: false,
        timeThreshold: null,
        accelerometerThreshold: null,
      },
    },
    templateGroups: opts.groups.map((g) => ({
      backgroundColor: null,
      columns: g.columns,
      columnSpacing: 12,
      expanded: true,
      label: g.label,
      labelColor: lightness(opts.background) > 0.6 ? "#212121" : "#ffffff",
      labelFontSize: 16,
      locked: false,
      name: g.label,
      rowSpacing: 12,
      templates: g.templates,
      outlineColor: "#E0E0E0",
    })),
    tracking: {
      enabled: false,
      required: false,
      lastKnownLocationsUpdateInterval: 60,
      tracksUploadInterval: -1,
      tracksCategory: "${projectName}",
      lastKnownLocationsCategory: "${projectName}",
    },
    userInputs: opts.userInputs,
    arcadeExpressions: [],
    version: QC_VERSION,
  };
}

export async function createQuickCapture(ctx: Ctx, args: AppArgs) {
  const service = await requireItemOfType(
    ctx,
    args.target,
    ["Feature Service"],
    "target (the feature layer the buttons add to)",
  );
  await requireAllowed(ctx, service.url);
  const o = (args.options ?? {}) as Record<string, any>;
  const { candidates } = await serviceLayers(ctx, service.url);
  if (!candidates.length) throw bad("The service has no layers.");
  const byRef = (ref: string | number | undefined) => {
    if (
      ref === undefined ||
      typeof ref === "number" ||
      /^\d+$/.test(String(ref))
    ) {
      const hit = candidates[Number(ref ?? 0)];
      if (!hit)
        throw bad(
          `layer ${ref} is out of range: the service has ${candidates.map((c: any) => c.name).join(", ")}.`,
        );
      return hit;
    }
    const hit = candidates.find(
      (c: any) => String(c.name).toLowerCase() === String(ref).toLowerCase(),
    );
    if (!hit)
      throw bad(
        `No layer named '${ref}' in the service: ${candidates.map((c: any) => c.name).join(", ")}.`,
      );
    return hit;
  };
  // each layer the buttons use is read once
  const read = new Map<string, Promise<QcLayer>>();
  const layerOf = (ref: string | number | undefined): Promise<QcLayer> => {
    const c = byRef(ref);
    if (!read.has(c.url)) {
      read.set(
        c.url,
        ctx.request(c.url).then((info: any) => {
          if (!GEOMETRIES.has(info.geometryType))
            throw bad(
              `'${info.name}' is a ${info.type ?? "table"} without point, line or polygon geometry: a button cannot add to it.`,
            );
          if (!/create|editing/i.test(String(info.capabilities ?? ""))) {
            throw bad(
              `'${info.name}' does not allow adding features (capabilities: ${info.capabilities}); turn editing on with portal_layer_schema action=capabilities.`,
            );
          }
          return { url: c.url, info, dataSourceId: uuid() };
        }),
      );
    }
    return read.get(c.url)!;
  };

  let specs: ButtonSpec[];
  if (Array.isArray(o.buttons) && o.buttons.length) specs = o.buttons;
  else if (o.button_field) {
    // one button per value of a field: its coded values, or the values the layer holds
    const l = await layerOf(args.layer);
    const f = fieldNamed(l.info, String(o.button_field));
    if (!f)
      throw bad(
        `options.button_field: '${l.info.name}' has no field '${o.button_field}'.`,
      );
    let values: { value: unknown; label: string }[] = (
      f.domain?.codedValues ?? []
    ).map((c: any) => ({ value: c.code, label: String(c.name) }));
    if (!values.length) {
      const res = await ctx.request(`${l.url}/query`, {
        where: `${f.name} IS NOT NULL`,
        outFields: f.name,
        returnDistinctValues: true,
        returnGeometry: false,
        orderByFields: f.name,
      });
      values = (res.features ?? []).map((x: any) => ({
        value: x.attributes?.[f.name],
        label: String(x.attributes?.[f.name]),
      }));
    }
    if (!values.length)
      throw bad(
        `options.button_field: ${f.name} has no coded values and the layer holds none yet; list the buttons in options.buttons.`,
      );
    specs = values
      .slice(0, MAX_BUTTONS)
      .map((v) => ({
        label: v.label,
        layer: args.layer,
        values: { [f.name]: v.value },
      }));
  } else {
    // a button for each layer that can take features
    specs = candidates
      .map((c: any, i: number) => ({ c, i }))
      .filter(
        ({ c }: any) => c.kind === "layer" && GEOMETRIES.has(c.geometryType),
      )
      .map(({ c, i }: any) => ({ label: String(c.name), layer: i }));
    if (!specs.length)
      throw bad("The service has no point, line or polygon layer to add to.");
  }
  if (specs.length > MAX_BUTTONS)
    throw new ArcGISError(
      `At most ${MAX_BUTTONS} buttons in a project.`,
      "too_many",
    );
  const layers: QcLayer[] = [];
  for (const s of specs) layers.push(await layerOf(s.layer ?? args.layer));

  // what is asked when a button is pressed: one question per layer field, shared by the buttons that ask it
  const inputIds = new Map<string, string>();
  const userInputs: unknown[] = [];
  specs.forEach((s, i) => {
    if (s.ask !== undefined && !Array.isArray(s.ask))
      throw bad(`buttons[${i}].ask is a list of field names.`);
    for (const name of s.ask ?? []) {
      const f = fieldNamed(layers[i].info, name);
      if (!f) continue; // button() names the missing field
      const key = `${layers[i].dataSourceId}|${f.name}`;
      if (inputIds.has(key)) continue;
      const id = String(userInputs.length + 1).padStart(3, "0");
      inputIds.set(key, id);
      userInputs.push(userInput(id, f));
    }
  });
  const columns = Math.trunc(Number(o.columns ?? 2));
  if (!(columns >= 1 && columns <= 4))
    throw bad("options.columns must be 1 to 4.");
  const background =
    o.background === undefined
      ? "#f3f3f4"
      : color(o.background, "options.background");
  const title = args.title?.trim() || `${service.title} capture`;
  const groups: { label: string; columns: number; templates: unknown[] }[] = [];
  specs.forEach((s, i) => {
    const label =
      String(s.group ?? title)
        .trim()
        .slice(0, 80) || title;
    let g = groups.find((x) => x.label === label);
    if (!g) groups.push((g = { label, columns, templates: [] }));
    g.templates.push(button(s, layers[i], i, inputIds));
  });
  const basemap = args.webmap_id
    ? await requireItemOfType(
        ctx,
        args.webmap_id,
        ["Web Map"],
        "webmap_id (the project's map)",
      )
    : null;
  // the designer asks for an address that receives data a device could not send
  const adminEmail = String(
    o.admin_email ??
      (await ctx.request(`${base(ctx)}/community/self`)).email ??
      "",
  ).trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adminEmail))
    throw bad(
      "options.admin_email is required: the address that receives data a device could not send.",
    );

  const { id } = await addItem(ctx, args.folder, {
    type: "QuickCapture Project",
    title,
    typeKeywords: "QuickCapture,QuickCapture Project",
    tags: [
      ...new Set(["QuickCapture", ...(args.tags ?? ["arcgis-web-mcp"])]),
    ].join(","),
    snippet: args.summary ?? `QuickCapture project for ${service.title}`,
  });
  return orRemove(ctx, [id], async () => {
    const used = [...new Map(layers.map((l) => [l.dataSourceId, l])).values()];
    const file = project({
      itemId: id,
      serviceItemId: service.id,
      layers: used,
      groups,
      userInputs,
      adminEmail,
      background,
      basemapId: basemap?.id ?? null,
    });
    await addResource(ctx, id, "qc.project.json", JSON.stringify(file));
    const item = await ctx.request(`${base(ctx)}/content/items/${id}`);
    // the link Esri documents for opening a project in the mobile app (QuickCapture help: integrate with other apps)
    return {
      app: itemCard(item, ctx.props.portal),
      open_in_app: `https://quickcapture.arcgis.app/?itemID=${id}`,
      groups: groups.map((g) => ({
        label: g.label,
        columns: g.columns,
        buttons: g.templates.map((t: any) => t.displayInfo.label),
      })),
      layers: used.map((l) => ({
        layer: l.info.name,
        geometry: String(l.info.geometryType)
          .replace("esriGeometry", "")
          .toLowerCase(),
        buttons: layers.filter((x) => x === l).length,
      })),
      ...(userInputs.length
        ? { asks: userInputs.map((u: any) => u.label) }
        : {}),
      basemap: basemap ? basemap.title : "the organization's default basemap",
      next:
        "Open the project in the QuickCapture designer to add button images or change the look, then share it with the people who collect " +
        "(portal_share): they also need to be able to add features to the layer.",
    };
  });
}

/** What action=templates says about a QuickCapture project. */
export const QUICKCAPTURE_HELP = {
  buttons:
    "options.buttons = [{label, values {FIELD: value} (what the button fills in; coded fields take a code), layer (of target: " +
    "index or name), group (buttons with the same group share a titled block), color #rrggbb, shape rounded | rectangle, size small | " +
    "medium | large | xLarge, photo none | optional | required (the layer needs attachments), ask [FIELD, ...] (asked when the " +
    "button is pressed), map_after true (shows the map after the capture to adjust the location)}]. Up to 48.",
  automatic:
    "Without buttons: options.button_field = FIELD makes one button per value of that field (its coded values, or the values the " +
    "layer holds); with neither, one button per point / line / polygon layer of target.",
  project:
    "options.columns 1-4 (buttons per row, default 2), options.background #rrggbb, options.admin_email (default your account's): " +
    "where data a device could not send goes; webmap_id = the map shown in the app (default the organization's basemap).",
  behaviour:
    "A point button adds a feature where the user stands; a line or polygon button records while it is on. GNSS fields " +
    "(esrignss_*) are filled from the device by themselves.",
};
