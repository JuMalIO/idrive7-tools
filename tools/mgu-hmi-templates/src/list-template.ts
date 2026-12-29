/**
 * A list page with mgu-render's embed surface behind its list, as an app asks for it (templates.ts; Ambient light's
 * states use two: LT_State_A4A_NewsDetailsPlayer and LT_State_A4A_DailyWeather). HmiMain3D builds its pages from widget files and names a few page types no file
 * defines; mgu-render's own template defines one of them (LT_State_A4A_WelcomeApp: the title bar and the surface). This
 * one is a copy of the HMI's own list page (its stock widget LT_State_Regular_ContentHidden: title bar, the list on its
 * own panel) with the surface added right after the title bar in the layout, under the list, and in the content area's
 * render pass (a copy of the stock page's ContentPreview node parameter for the surface: the HMI draws what is behind
 * its list in a pass of its own, and with it the list's panel and the focus row; without it neither is drawn). Where
 * the pixels go is the box of mgu-render's template (embed_area).
 *   The page's name matters: the HMI lays the list out by its type name. LT_State_A4A_Wide and LT_State_A4A_Player_Wide
 * put the list's scroll bar inside the panel's edge, LT_State_A4A_NewsDetailsPlayer (and DailyWeather) at the edge as
 * the stock page does (VM 2026-12-02, the same page built under each name).
 *   Made from the unit's own files, never from BMW's published: the stock widget file, mgu-render's template (its
 * surface child, the values it is bound to and its layout element) and the HMI program's identifier numbers
 * (hmi-identifiers.ts). Same edit as idrive7-hmi/tools/embed-list-template.py, at wire level (protobuf-wire.ts); the
 * field numbers are those of the HMI's schemas (TWidget 1 type, 3 child, 4 externalModelValue, 7 nodeParam, 9 layout;
 * TWidgetCollection 1 widget): read with idrive7-hmi/re/hmilib.py.
 */
import {
  editAt,
  fieldsAt,
  floatField,
  fieldsNumbered,
  innerFields,
  insertAfterLast,
  lengthDelimitedField,
  messageField,
  parseFields,
  serializeFields,
  varintField,
  varintValue,
  WireField,
} from './protobuf-wire';
import { HmiIdentifiers } from './hmi-identifiers';
import { HmiTemplate } from './templates';

/** TWidgetCollection */
const COLLECTION_WIDGET = 1;
/** TWidget */
const WIDGET_TYPE = 1;
const WIDGET_CHILD = 3;
const WIDGET_EXTERNAL_VALUE = 4;
const WIDGET_NODE_PARAM = 7;
const WIDGET_LAYOUT = 9;
/** TIdentifier */
const IDENTIFIER_VALUE = 1;
/** TChildWidget, TExternalModelParameter, TNodeParam, TLayoutStaticElement: the identifier or key they are named by */
const NAMED_BY = 1;
/** TNodeParam.node (a TDataBinding) -> provider (TDataProvider) -> variant (TVariant) -> AsciiString */
const NODE_PARAM_NODE = 2;
const BINDING_PROVIDER = 2;
const PROVIDER_VARIANT = 1;
const VARIANT_ASCII_STRING = 2;
/** TWidget.layout (TLayout) -> staticLayout (TLayoutStatic) -> element[0] (TLayoutStaticElement) -> nestedLayout (TLayout) -> staticLayout -> element* */
const LAYOUT_STATIC = 2;
const STATIC_ELEMENT = 1;
const ELEMENT_NESTED_LAYOUT = 2;
const LAYOUT_ELEMENTS_PATH = [
  WIDGET_LAYOUT,
  LAYOUT_STATIC,
  STATIC_ELEMENT,
  ELEMENT_NESTED_LAYOUT,
  LAYOUT_STATIC,
];

/** TLayout: its kinds (TLayoutStatic: elements 1, each with the child 1 and a nested layout 2; the others: elements 2, each a
 * base 1 holding the child 1 and a nested layout 2) */
const LAYOUT_KINDS_WITH_BASE = [3, 4, 5, 6, 9, 10, 11, 12, 13, 15, 16];
const LAYOUT_VERTICAL_DYNAMIC = 6;
const KIND_ELEMENT = 2;
const ELEMENT_BASE = 1;
/** THVDynamicBaseElement.sizeMin, sizeMax (TDataBindings: provider 2 -> variant 1 -> Numeric 5 -> Float 3) */
const DYNAMIC_SIZE_MIN = 3;
const DYNAMIC_SIZE_MAX = 4;
const VARIANT_NUMERIC = 5;
const NUMERIC_FLOAT = 3;
/** TLayoutStaticElement.size: provider 2 -> operation 5 (MuxVec3) -> operands 3 (width, depth, height), each a binding */
const STATIC_ELEMENT_SIZE = 3;
const PROVIDER_OPERATION = 5;
const OPERATION_OPERAND = 3;
/** TExternalModelParameter.variant 2 -> Numeric 5 -> Vec4f 6 (x 1, y 2, z 3, w 4) */
const EXTERNAL_VALUE_VARIANT = 2;
const NUMERIC_VEC4F = 6;
const VEC_Z = 3;

/** the page value the surface samples its texture by (mgu-render's template: x, y, width, height as shares) */
const TEXTURE_RECTANGLE = 'TextureRectangle';

/** the surface child in mgu-render's template */
const SURFACE_CHILD = 'layer';
/** the stock list pages' node parameter of the content area's render pass */
const CONTENT_PASS = 'ContentPreview';

/** the widgets of a widget file (a TWidgetCollection) */
function widgetsOf(collection: Buffer): WireField[] {
  return fieldsNumbered(parseFields(collection), COLLECTION_WIDGET);
}

/** the number a field's message names itself by (TIdentifier.value of its first field NAMED_BY) */
function identifierOf(inner: WireField[]): number | undefined {
  const identifier = fieldsNumbered(inner, NAMED_BY)[0];
  return identifier
    ? varintValue(innerFields(identifier), IDENTIFIER_VALUE)
    : undefined;
}

/** a widget's type number */
function typeOf(widget: WireField[]): number | undefined {
  const type = fieldsNumbered(widget, WIDGET_TYPE)[0];
  return type ? varintValue(innerFields(type), IDENTIFIER_VALUE) : undefined;
}

/** a TDataBinding of a fixed float */
function floatBinding(number: number, value: number): WireField {
  return messageField(number, [
    messageField(BINDING_PROVIDER, [
      messageField(PROVIDER_VARIANT, [
        messageField(VARIANT_NUMERIC, [floatField(NUMERIC_FLOAT, value)]),
      ]),
    ]),
  ]);
}

/** a float field's value */
function floatOf(field: WireField): number {
  return field.payload.readFloatLE(0);
}

/**
 * The surface's layout element and its TextureRectangle value, without `columns` columns at the right: the element
 * narrower by that much, the texture's right edge moved in by the same share (pixels stay 1:1)
 */
function cropSurfaceRight(
  element: WireField,
  textureRectangle: WireField,
  columns: number
): { element: WireField; textureRectangle: WireField } {
  const widthPath = [
    STATIC_ELEMENT_SIZE,
    BINDING_PROVIDER,
    PROVIDER_OPERATION,
    OPERATION_OPERAND,
    BINDING_PROVIDER,
    PROVIDER_VARIANT,
    VARIANT_NUMERIC,
  ];
  const widthField = fieldsNumbered(
    fieldsAt(innerFields(element), widthPath),
    NUMERIC_FLOAT
  )[0];

  if (!widthField) {
    throw new Error("the surface's layout element has no fixed width");
  }

  const width = floatOf(widthField);
  const kept = width - columns;
  const withFloat = (value: number) => (numeric: WireField[]) =>
    numeric.map((field) =>
      field.number === NUMERIC_FLOAT ? floatField(NUMERIC_FLOAT, value) : field
    );
  return {
    element: messageField(
      STATIC_ELEMENT,
      editAt(innerFields(element), widthPath, withFloat(kept))
    ),
    textureRectangle: messageField(
      WIDGET_EXTERNAL_VALUE,
      editAt(
        innerFields(textureRectangle),
        [EXTERNAL_VALUE_VARIANT, VARIANT_NUMERIC, NUMERIC_VEC4F],
        (vector) =>
          vector.map((field) =>
            field.number === VEC_Z ? floatField(VEC_Z, kept / width) : field
          )
      )
    ),
  };
}

/** a stock widget of the widget file, by its type name */
function stockWidgetOf(
  ids: HmiIdentifiers,
  stockFile: Buffer,
  name: string
): WireField[] {
  const type = ids.idOf('WidgetType', name);
  const widget = widgetsOf(stockFile)
    .map(innerFields)
    .find((fields) => typeOf(fields) === type);

  if (!widget) {
    throw new Error('the stock widget file has no ' + name);
  }

  return widget;
}

/** whether the HMI's own widget file defines this page type (a template of that name would replace BMW's page) */
export function stockFileDefines(
  ids: HmiIdentifiers,
  stockFile: Buffer,
  name: string
): boolean {
  const type = ids.idOf('WidgetType', name);
  return widgetsOf(stockFile)
    .map(innerFields)
    .some((fields) => typeOf(fields) === type);
}

/** a layout element's child number and nested layout, for either form (static, or with a base) */
function elementParts(
  kind: number,
  element: WireField
): { child: number | undefined; nested: WireField | undefined } {
  const holder =
    kind === LAYOUT_STATIC
      ? innerFields(element)
      : innerFields(
          fieldsNumbered(innerFields(element), ELEMENT_BASE)[0] ?? element
        );
  return {
    child: identifierOf(holder),
    nested: fieldsNumbered(holder, ELEMENT_NESTED_LAYOUT)[0],
  };
}

/**
 * A TLayout's fields with the vertical dynamic layout that holds the child edited (searched through the nested
 * layouts); undefined when no such layout is in it
 */
function editColumnHolding(
  layout: WireField[],
  child: number,
  edit: (column: WireField[]) => WireField[]
): WireField[] | undefined {
  for (let i = 0; i < layout.length; i++) {
    const kindField = layout[i];

    if (
      !kindField ||
      (kindField.number !== LAYOUT_STATIC &&
        !LAYOUT_KINDS_WITH_BASE.includes(kindField.number))
    ) {
      continue;
    }

    const kind = kindField.number;
    const kindFields = innerFields(kindField);
    const elementNumber =
      kind === LAYOUT_STATIC ? STATIC_ELEMENT : KIND_ELEMENT;
    let changed: WireField[] | undefined;

    if (
      kind === LAYOUT_VERTICAL_DYNAMIC &&
      fieldsNumbered(kindFields, elementNumber).some(
        (e) => elementParts(kind, e).child === child
      )
    ) {
      changed = edit(kindFields);
    } else {
      for (let k = 0; k < kindFields.length && !changed; k++) {
        const element = kindFields[k];

        if (element?.number !== elementNumber) {
          continue;
        }

        const nested = elementParts(kind, element).nested;
        const nestedChanged =
          nested && editColumnHolding(innerFields(nested), child, edit);

        if (nestedChanged) {
          const path = kind === LAYOUT_STATIC ? [] : [ELEMENT_BASE];
          const newElement = messageField(
            elementNumber,
            editAt(innerFields(element), path, (holder) =>
              holder.map((field) =>
                field.number === ELEMENT_NESTED_LAYOUT
                  ? messageField(ELEMENT_NESTED_LAYOUT, nestedChanged)
                  : field
              )
            )
          );
          changed = kindFields
            .slice(0, k)
            .concat([newElement], kindFields.slice(k + 1));
        }
      }
    }

    if (changed) {
      return layout
        .slice(0, i)
        .concat([messageField(kind, changed)], layout.slice(i + 1));
    }
  }

  return undefined;
}

/** the page with the dynamic top list of template.dynamicTop added (its child, render pass, values and layout element) */
function withDynamicTop(
  ids: HmiIdentifiers,
  stockFile: Buffer,
  page: WireField[],
  top: NonNullable<HmiTemplate['dynamicTop']>
): WireField[] {
  const donor = stockWidgetOf(ids, stockFile, top.donor);
  const listId = ids.idOf('Widget', top.list);
  const aboveId = ids.idOf('Widget', top.above);
  const passId = ids.idOf('NodeParameter', top.list);

  const child = fieldsNumbered(donor, WIDGET_CHILD).find(
    (field) => identifierOf(innerFields(field)) === listId
  );
  const pass = fieldsNumbered(donor, WIDGET_NODE_PARAM).find(
    (field) => identifierOf(innerFields(field)) === passId
  );
  let element: WireField | undefined;
  editColumnHolding(fieldsAt(donor, [WIDGET_LAYOUT]), listId, (column) => {
    element = fieldsNumbered(column, KIND_ELEMENT).find(
      (e) => elementParts(LAYOUT_VERTICAL_DYNAMIC, e).child === listId
    );
    return column;
  });

  if (!child || !pass || !element) {
    throw new Error(
      top.donor +
        ' has no ' +
        top.list +
        ' (child, render pass and layout element)'
    );
  }

  // no minimum height: empty, it takes none
  const noMinimum = messageField(
    KIND_ELEMENT,
    editAt(innerFields(element), [ELEMENT_BASE], (base) =>
      base.map((field) =>
        field.number === DYNAMIC_SIZE_MIN
          ? floatBinding(DYNAMIC_SIZE_MIN, 0)
          : field
      )
    )
  );
  // the list below: at most what the column leaves it
  const capped = (listElement: WireField) =>
    messageField(
      KIND_ELEMENT,
      editAt(innerFields(listElement), [ELEMENT_BASE], (base) =>
        base.map((field) =>
          field.number === DYNAMIC_SIZE_MAX
            ? floatBinding(DYNAMIC_SIZE_MAX, top.aboveMaxHeight)
            : field
        )
      )
    );

  let widget = insertAfterLast(page, child);
  const pageKeys = fieldsNumbered(widget, WIDGET_EXTERNAL_VALUE).map((field) =>
    identifierOf(innerFields(field))
  );

  for (const value of fieldsNumbered(donor, WIDGET_EXTERNAL_VALUE)) {
    if (!pageKeys.includes(identifierOf(innerFields(value)))) {
      widget = insertAfterLast(widget, value);
    }
  }

  widget = insertAfterLast(widget, pass);
  // the layout: the page's list column, the top list's element first
  const layoutIndex = widget.findIndex(
    (field) => field.number === WIDGET_LAYOUT
  );
  const layout = widget[layoutIndex];
  const newLayout =
    layout &&
    editColumnHolding(innerFields(layout), aboveId, (column) => {
      const first = column.findIndex((field) => field.number === KIND_ELEMENT);
      const below = column
        .slice(first)
        .map((field) =>
          field.number === KIND_ELEMENT &&
          elementParts(LAYOUT_VERTICAL_DYNAMIC, field).child === aboveId
            ? capped(field)
            : field
        );
      return column.slice(0, first).concat([noMinimum], below);
    });

  if (!newLayout) {
    throw new Error('the page has no column holding ' + top.above);
  }

  return widget
    .slice(0, layoutIndex)
    .concat(
      [messageField(WIDGET_LAYOUT, newLayout)],
      widget.slice(layoutIndex + 1)
    );
}

/** the new page's widget file (a TWidgetCollection holding one widget) */
export function makeListTemplate(
  ids: HmiIdentifiers,
  stockFile: Buffer,
  donorFile: Buffer,
  template: HmiTemplate
): Buffer {
  const stockType = ids.idOf('WidgetType', template.stock);
  const stockWidget = widgetsOf(stockFile)
    .map(innerFields)
    .find((widget) => typeOf(widget) === stockType);

  if (!stockWidget) {
    throw new Error('the stock widget file has no ' + template.stock);
  }

  const donorFirst = widgetsOf(donorFile)[0];

  if (!donorFirst) {
    throw new Error("mgu-render's template file holds no widget");
  }

  const donorWidget = innerFields(donorFirst);
  const surfaceId = ids.idOf('Widget', SURFACE_CHILD);

  // mgu-render's template: its surface child, the values the page binds, the surface's place in the layout
  const child = fieldsNumbered(donorWidget, WIDGET_CHILD).find(
    (field) => identifierOf(innerFields(field)) === surfaceId
  );
  const donorElement = fieldsAt(donorWidget, LAYOUT_ELEMENTS_PATH)
    .filter((field) => field.number === STATIC_ELEMENT)
    .find((field) => identifierOf(innerFields(field)) === surfaceId);

  if (!child || !donorElement) {
    throw new Error(
      "mgu-render's template has no surface child " + SURFACE_CHILD
    );
  }

  const stockKeys = fieldsNumbered(stockWidget, WIDGET_EXTERNAL_VALUE).map(
    (field) => identifierOf(innerFields(field))
  );
  let donorValues = fieldsNumbered(donorWidget, WIDGET_EXTERNAL_VALUE).filter(
    (field) => !stockKeys.includes(identifierOf(innerFields(field)))
  );
  let element = donorElement;

  if (template.surfaceCropRight > 0) {
    const textureId = ids.idOf('Parameter', TEXTURE_RECTANGLE);
    const texture = donorValues.find(
      (field) => identifierOf(innerFields(field)) === textureId
    );

    if (!texture) {
      throw new Error("mgu-render's template has no " + TEXTURE_RECTANGLE);
    }

    const cropped = cropSurfaceRight(
      element,
      texture,
      template.surfaceCropRight
    );
    element = cropped.element;
    donorValues = donorValues.map((field) =>
      field === texture ? cropped.textureRectangle : field
    );
  }

  // the content area's render pass, for the surface
  const passId = ids.idOf('NodeParameter', CONTENT_PASS);
  const pass = fieldsNumbered(stockWidget, WIDGET_NODE_PARAM).find(
    (field) => identifierOf(innerFields(field)) === passId
  );

  if (!pass) {
    throw new Error(
      'the stock widget has no ' + CONTENT_PASS + ' node parameter'
    );
  }

  const surfaceIdentifier = fieldsNumbered(innerFields(child), NAMED_BY)[0];
  const passCopy = messageField(
    WIDGET_NODE_PARAM,
    editAt(
      innerFields(pass).map((field) =>
        field.number === NAMED_BY && surfaceIdentifier
          ? surfaceIdentifier
          : field
      ),
      [NODE_PARAM_NODE, BINDING_PROVIDER, PROVIDER_VARIANT],
      (variant) =>
        variant
          .filter((field) => field.number !== VARIANT_ASCII_STRING)
          .concat([
            lengthDelimitedField(
              VARIANT_ASCII_STRING,
              Buffer.from(SURFACE_CHILD, 'latin1')
            ),
          ])
    )
  );

  let widget = stockWidget.map((field) =>
    field.number === WIDGET_TYPE
      ? messageField(WIDGET_TYPE, [
          varintField(IDENTIFIER_VALUE, ids.idOf('WidgetType', template.name)),
        ])
      : field
  );
  widget = insertAfterLast(widget, child);

  for (const value of donorValues) {
    widget = insertAfterLast(widget, value);
  }

  widget = insertAfterLast(widget, passCopy);
  // right after the title bar (the first element), before the content area and the list: drawn under them
  widget = editAt(widget, LAYOUT_ELEMENTS_PATH, (elements) => {
    const firstElement = elements.findIndex(
      (field) => field.number === STATIC_ELEMENT
    );
    return elements
      .slice(0, firstElement + 1)
      .concat([element], elements.slice(firstElement + 1));
  });

  if (template.dynamicTop) {
    widget = withDynamicTop(ids, stockFile, widget, template.dynamicTop);
  }

  return serializeFields([messageField(COLLECTION_WIDGET, widget)]);
}
