// A styled single-choice dropdown on @effect/ui-kit's headless Select. It
// keeps whether its popup is open; the caller owns the value and hears
// `Picked`. As a filter, an empty value is the "all" choice, drawn as the
// first item; as a field, it picks one of the items.
import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Select } from "@effect/ui-kit"
import { Schema } from "effect"
import { Icon } from "./ui.ts"

export const DropdownItem = Schema.Struct({ value: Schema.String, label: Schema.String })
export type DropdownItem = typeof DropdownItem.Type

export const DropdownEvents = UiSchema.TaggedEnum({
  Picked: { value: Schema.String }
})

const DropdownMessage = UiSchema.TaggedEnum({
  RequestedOpenSelect: {},
  RequestedCloseSelect: {},
  PickedSelectChoice: { value: Schema.String }
})

// The Select counts "" as no value, so the "all" item carries this instead.
const anyValue = "\u0000any"

export const Dropdown = Html.component({
  name: "Dropdown",
  props: Schema.Struct({
    // Names the control. A filter's "all" item shows it, such as "All countries".
    label: Schema.String,
    value: Schema.String,
    items: Schema.Array(DropdownItem),
    variant: Schema.Literals(["filter", "field"])
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: DropdownMessage,
  events: DropdownEvents,
  restore: false
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpenSelect: ($) => $.evolve({ open: true }),
    RequestedCloseSelect: ($) => $.evolve({ open: false }),
    PickedSelectChoice: ($, { value }) =>
      $.evolve({ open: false }).emit(DropdownEvents.Picked({ value: value === anyValue ? "" : value }))
  },
  view: (h, model) => {
    const props = h.props
    // A value the facets don't list yet, such as one handed over from the
    // overview before they load, still shows in the trigger.
    const filter = props.variant === "filter"
    const listed = props.value === "" || props.items.some((item) => item.value === props.value)
    const items = [
      ...(filter ? [{ value: anyValue, label: props.label }] : []),
      ...props.items,
      ...(listed ? [] : [{ value: props.value, label: props.value }])
    ]
    const active = filter && props.value !== ""
    return Select(h, {
      props: {
        open: model.open,
        value: filter && props.value === "" ? anyValue : props.value,
        items,
        modal: false,
        alignItemWithTrigger: false,
        side: "bottom",
        align: "start",
        sideOffset: 6,
        collisionPadding: 12
      },
      onEmit: {
        RequestedOpen: () => DropdownMessage.RequestedOpenSelect(),
        RequestedClose: () => DropdownMessage.RequestedCloseSelect(),
        // A single select picks one value, or none.
        Picked: ({ value }) => DropdownMessage.PickedSelectChoice({ value: [value].flat()[0] ?? anyValue }),
        Settled: () => undefined
      },
      view: (select) =>
        h.span.class("contents").children(
          select
            .trigger(h.button)
            .attr("type", "button")
            .attr("aria-label", props.label)
            .class(
              "inline-flex cursor-pointer items-center gap-2 border transition-colors focus-visible:border-mark focus-visible:outline-none data-[popup-open]:border-mark",
              filter
                ? "h-9 max-w-48 rounded-lg pr-2.5 pl-3 text-[14px]"
                : "h-10 max-w-56 min-w-40 justify-between rounded-[10px] pr-3 pl-3.5",
              active
                ? "border-mark/50 bg-mark-soft text-ink"
                : filter
                ? "border-line bg-surface text-ink-2 hover:border-ink-3/60"
                : "border-line bg-surface text-ink hover:border-ink-3/60"
            )
            .children(
              select.value(h.span).class("truncate"),
              select
                .icon(h.span)
                .class("flex text-ink-3 transition-transform duration-150 data-[popup-open]:rotate-180")
                .children(Icon(h, "chevron-down", filter ? "size-3.5" : "size-4"))
            ),
          select
            .positioner(h.div)
            .class("m-0 overflow-visible border-0 bg-transparent p-0 outline-none")
            .children(
              select
                .popup(h.div)
                .class(
                  "max-h-[min(22rem,var(--available-height))] min-w-[max(var(--anchor-width),11rem)] max-w-80 origin-(--transform-origin) overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1 text-[14px] text-ink shadow-[0_8px_28px_-6px_rgb(0_0_0/0.18),0_2px_6px_-2px_rgb(0_0_0/0.08)] outline-none transition-[opacity,scale] duration-150 ease-out data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0"
                )
                .children(
                  ...items.map((item, index) =>
                    h.span.key(item.value).class("contents").children(
                      filter && index === 1 && h.div.class("mx-1.5 my-1 h-px bg-line").attr("role", "separator"),
                      select
                        .item({ element: h.div, value: item.value })
                        .class(
                          "flex cursor-pointer items-center gap-2 rounded-lg py-1.5 pr-2 pl-2.5 outline-none select-none data-[highlighted]:bg-frame data-[selected]:font-medium"
                        )
                        .children(
                          select.itemText(h.div).class("min-w-0 flex-1 truncate").children(item.label),
                          h.span.class("flex w-4 flex-none justify-center text-mark").children(
                            select.itemIndicator({ element: h.span, value: item.value })?.class("flex").children(
                              Icon(h, "check", "size-3.5")
                            )
                          )
                        )
                    )
                  )
                )
            )
        )
    })
  }
})
