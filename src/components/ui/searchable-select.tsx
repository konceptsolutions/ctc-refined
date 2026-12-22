import * as React from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import {
  filterSearchableSelectOptionsWithFamilyExpansion,
  type PartSearchableSelectOption,
} from "@/lib/part-family-search";
import { PartIdentityBadges } from "@/components/parts/PartIdentityBadges";

export interface SearchableSelectOption {
  value: string;
  label: string;
  description?: string;
  /** Extra text shown in the dropdown list only (e.g. brand), not in the selected field */
  listOnlyDescription?: string;
  /** DB part_no family key — expands alternates when searching by part number */
  familyKey?: string;
  /** UI Part No (DB master_part_no) */
  uiPartNo?: string;
  /** UI Master Part (DB part_no) */
  uiMasterPart?: string;
}

interface SearchableSelectProps {
  options: SearchableSelectOption[];
  value?: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  allowCustom?: boolean;
  onCreate?: (value: string) => void;
  createLabel?: string;
  /** When true, the closed input shows only the label (not description). */
  selectedDisplayLabelOnly?: boolean;
  /** Fired when the user types in the search field (remote / async option loading). */
  onSearchChange?: (query: string) => void;
  /** Open the dropdown and focus the input when mounted or when set to true. */
  autoOpen?: boolean;
  /** Called after auto-open has been applied (use to clear parent trigger state). */
  onAutoOpenHandled?: () => void;
  /**
   * Max options rendered in the open list. Large catalogs should be searched,
   * not fully mounted in the DOM.
   */
  maxDisplayedOptions?: number;
  /**
   * When there is no search text and options exceed this count, require typing
   * instead of dumping the full catalog into the dropdown.
   */
  requireSearchAbove?: number;
  /**
   * Shown when `value` is set but the matching option is not in `options` yet
   * (e.g. the catalog is still loading on edit).
   */
  selectedLabel?: string;
}

const DEFAULT_MAX_DISPLAYED_OPTIONS = 80;
const DEFAULT_REQUIRE_SEARCH_ABOVE = 120;

export const SearchableSelect = React.memo(function SearchableSelect({
  options,
  value,
  onValueChange,
  placeholder = "Select...",
  className,
  disabled = false,
  allowCustom = false,
  onCreate,
  createLabel = "item",
  selectedDisplayLabelOnly = false,
  onSearchChange,
  autoOpen = false,
  onAutoOpenHandled,
  maxDisplayedOptions = DEFAULT_MAX_DISPLAYED_OPTIONS,
  requireSearchAbove = DEFAULT_REQUIRE_SEARCH_ABOVE,
  selectedLabel,
  ...props
}: SearchableSelectProps & React.ComponentProps<typeof Input>) {
  const [isOpen, setIsOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [isFocused, setIsFocused] = React.useState(false);
  const searchQueryRef = React.useRef(searchQuery);
  /** Keyboard highlight row index within filteredOptions */
  const [highlightIndex, setHighlightIndex] = React.useState(0);
  const highlightIndexRef = React.useRef(0);
  /** True once the user moves the highlight (arrows / hover) for the current search. */
  const userNavigatedRef = React.useRef(false);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const dropdownRef = React.useRef<HTMLDivElement>(null);
  const suppressFocusCloseRef = React.useRef(false);
  /** True while the pointer is down on the list (incl. native scrollbar drag). */
  const listPointerActiveRef = React.useRef(false);

  const [dropdownPosition, setDropdownPosition] = React.useState({
    top: 0,
    left: 0,
    width: 0,
  });

  React.useEffect(() => {
    searchQueryRef.current = searchQuery;
  }, [searchQuery]);

  const selectedOption = value
    ? options.find((opt) => opt.value === value)
    : undefined;
  const selectedPartIdentity =
    selectedOption?.uiPartNo || selectedOption?.uiMasterPart
      ? [selectedOption.uiPartNo, selectedOption.uiMasterPart]
          .map((v) => String(v || "").trim())
          .filter(Boolean)
          .join(" / ")
      : "";
  const displayValue = selectedOption
    ? selectedDisplayLabelOnly
      ? selectedPartIdentity || selectedOption.label
      : [
          selectedPartIdentity || selectedOption.label,
          selectedOption.description,
        ]
          .filter(Boolean)
          .join(" - ")
    : selectedLabel || (allowCustom ? value || "" : "");
  const showSelectedPartBadges = Boolean(
    value &&
      selectedOption &&
      (selectedOption.uiPartNo || selectedOption.uiMasterPart) &&
      !isFocused &&
      !isOpen,
  );

  // While focused, always show what the user is typing (even when empty).
  const inputValue = isFocused || isOpen ? searchQuery : displayValue;

  const filteredOptions = React.useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query && options.length > requireSearchAbove) {
      return [] as SearchableSelectOption[];
    }

    let matched = options;
    if (query) {
      const hasFamilyKeys = options.some(
        (opt) => opt.familyKey || opt.uiMasterPart || opt.uiPartNo,
      );
      if (hasFamilyKeys) {
        matched = filterSearchableSelectOptionsWithFamilyExpansion(
          options as PartSearchableSelectOption[],
          query,
        );
      } else {
        matched = options.filter(
          (opt) =>
            opt.label.toLowerCase().includes(query) ||
            opt.description?.toLowerCase().includes(query) ||
            opt.listOnlyDescription?.toLowerCase().includes(query),
        );
      }
    }

    return matched.slice(0, Math.max(1, maxDisplayedOptions));
  }, [options, searchQuery, maxDisplayedOptions, requireSearchAbove]);

  const requireSearchHint =
    !searchQuery.trim() && options.length > requireSearchAbove;
  const showingCappedResults =
    Boolean(searchQuery.trim()) &&
    filteredOptions.length >= maxDisplayedOptions;

  React.useEffect(() => {
    highlightIndexRef.current = highlightIndex;
  }, [highlightIndex]);

  React.useEffect(() => {
    setHighlightIndex(0);
    userNavigatedRef.current = false;
  }, [searchQuery, isOpen]);

  React.useEffect(() => {
    const len = filteredOptions.length;
    setHighlightIndex((hi) =>
      len === 0 ? 0 : Math.min(Math.max(hi, 0), len - 1),
    );
  }, [filteredOptions.length]);

  React.useLayoutEffect(() => {
    if (!isOpen || filteredOptions.length === 0) return;
    const root = dropdownRef.current;
    if (!root) return;
    const safeIdx = Math.min(
      Math.max(highlightIndex, 0),
      filteredOptions.length - 1,
    );
    const el = root.querySelector<HTMLElement>(
      `[data-ss-option-index="${safeIdx}"]`,
    );
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [highlightIndex, isOpen, filteredOptions]);

  const exactMatch = React.useMemo(() => {
    if (!searchQuery) return true;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return options.some(
      (opt) =>
        opt.label.toLowerCase() === q ||
        String(opt.value).toLowerCase() === q ||
        String(opt.uiPartNo || "").toLowerCase() === q ||
        String(opt.uiMasterPart || "").toLowerCase() === q,
    );
  }, [options, searchQuery]);

  const partCodeContext = React.useMemo(() => {
    const hints = [
      placeholder,
      createLabel,
      props.name,
      props.id,
      props["aria-label"],
      className,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return (
      hints.includes("part no") ||
      hints.includes("part number") ||
      hints.includes("master part") ||
      hints.includes("master_part") ||
      hints.includes("partno")
    );
  }, [placeholder, createLabel, props.name, props.id, props["aria-label"], className]);

  // Calculate dropdown position (viewport coords for position:fixed)
  const updateDropdownPosition = React.useCallback(() => {
    const anchor = inputRef.current ?? containerRef.current;
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const viewportWidth = window.innerWidth;
      const dropdownHeight = 240; // max-h-60 = 240px
      const spaceBelow = viewportHeight - rect.bottom;
      const spaceAbove = rect.top;
      const padding = 8; // Padding from viewport edges
      const gap = 4; // Gap between input and dropdown

      // FORCE opening downward - only open above if there's less than 30px below
      // and significantly more space above (at least 200px more)
      const absoluteMinimumSpace = 30;
      const openAbove =
        spaceBelow < absoluteMinimumSpace && spaceAbove - spaceBelow > 200;

      // getBoundingClientRect is viewport-relative — do not add scroll offsets
      // when the portal uses position:fixed.
      let top: number;
      if (openAbove) {
        // ONLY in extreme cases where we absolutely can't show dropdown below
        top = rect.top - dropdownHeight - gap;
        if (top < padding) {
          top = padding;
        }
      } else {
        // ALWAYS position below the input (default behavior)
        top = rect.bottom + gap;

        // If dropdown extends beyond viewport bottom, clip it but keep it below
        // The dropdown has max-h-60 and overflow-auto so it will scroll
        const maxTop = viewportHeight - padding;
        if (top + dropdownHeight > maxTop) {
          // Still keep it below the input, just ensure it fits in viewport
          // Calculate max height we can show
          const availableHeight = maxTop - top;
          // Even if very small, keep it below - it will scroll
          if (availableHeight < 50) {
            // Last resort: only if less than 50px available, position at bottom
            top = maxTop - Math.min(dropdownHeight, availableHeight + 50);
          }
          // Otherwise, keep top as is (rect.bottom + gap) - dropdown will scroll
        }
      }

      // Match dropdown width to the input field (never wider than the trigger)
      let left = rect.left;
      const dropdownWidth = rect.width;

      if (left + dropdownWidth > viewportWidth - padding) {
        left = viewportWidth - dropdownWidth - padding;
      }
      if (left < padding) {
        left = padding;
      }

      setDropdownPosition({
        top,
        left,
        width: Math.min(dropdownWidth, viewportWidth - padding * 2), // Ensure it fits in viewport
      });
    }
  }, []);

  // Update position when opening
  React.useEffect(() => {
    if (isOpen) {
      // Use double requestAnimationFrame to ensure DOM is fully updated after layout changes
      // This is especially important when other sections (like expense fields) expand/collapse
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          updateDropdownPosition();
        });
      });
      // Also update after a small delay to catch any late layout changes
      const timeoutId = setTimeout(() => {
        updateDropdownPosition();
      }, 10);

      // Update position on scroll/resize
      const handleUpdate = () => {
        requestAnimationFrame(() => {
          updateDropdownPosition();
        });
      };
      window.addEventListener("scroll", handleUpdate, true);
      window.addEventListener("resize", handleUpdate);
      return () => {
        clearTimeout(timeoutId);
        window.removeEventListener("scroll", handleUpdate, true);
        window.removeEventListener("resize", handleUpdate);
      };
    }
  }, [isOpen, updateDropdownPosition]);

  React.useLayoutEffect(() => {
    if (!autoOpen || disabled) return;

    suppressFocusCloseRef.current = true;
    setIsOpen(true);
    setIsFocused(true);
    setSearchQuery("");
    setHighlightIndex(0);

    const focusFrame = requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
      requestAnimationFrame(() => {
        updateDropdownPosition();
        suppressFocusCloseRef.current = false;
        onAutoOpenHandled?.();
      });
    });

    return () => cancelAnimationFrame(focusFrame);
  }, [autoOpen, disabled, onAutoOpenHandled, updateDropdownPosition]);

  // Close only on true outside presses. Native scrollbar clicks often report
  // document/html as event.target — hit-test the list's visual bounds instead.
  // Do NOT close on input blur; scrollbar interaction always blurs the input.
  React.useEffect(() => {
    if (!isOpen) return;

    const pointInRect = (x: number, y: number, el: HTMLElement | null) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return (
        x >= r.left - 2 &&
        x <= r.right + 2 &&
        y >= r.top - 2 &&
        y <= r.bottom + 2
      );
    };

    const isOnSelect = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (containerRef.current?.contains(target)) return true;
      if (dropdownRef.current?.contains(target)) return true;
      // Scrollbar / empty track: target is often not the list node.
      if (pointInRect(event.clientX, event.clientY, dropdownRef.current)) {
        return true;
      }
      if (pointInRect(event.clientX, event.clientY, containerRef.current)) {
        return true;
      }
      return false;
    };

    const onPointerDown = (event: PointerEvent) => {
      if (isOnSelect(event)) {
        if (pointInRect(event.clientX, event.clientY, dropdownRef.current)) {
          listPointerActiveRef.current = true;
        }
        return;
      }
      listPointerActiveRef.current = false;
      setIsOpen(false);
      setSearchQuery("");
      setIsFocused(false);
    };

    const onPointerUp = () => {
      if (!listPointerActiveRef.current) return;
      listPointerActiveRef.current = false;
      // Restore typing focus after scrollbar drag without closing.
      requestAnimationFrame(() => {
        if (dropdownRef.current) {
          inputRef.current?.focus({ preventScroll: true });
        }
      });
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerUp, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerUp, true);
    };
  }, [isOpen]);

  const selectAllInputText = React.useCallback(() => {
    requestAnimationFrame(() => {
      inputRef.current?.select();
    });
  }, []);

  const openDropdown = React.useCallback(() => {
    setIsOpen(true);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        updateDropdownPosition();
      });
    });
  }, [updateDropdownPosition]);

  // Handle input change: only update search query for filtering options
  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.value;
    setSearchQuery(newValue);
    onSearchChange?.(newValue);

    if (newValue.length > 0) {
      openDropdown();
    } else {
      // Keep the list open while clearing so users can browse all options
      openDropdown();
      if (value && value !== "__all__") {
        onValueChange("");
      }
    }

    // Only clear the value when the field is emptied; otherwise defer onValueChange
    // until blur/select so parent filters are not updated on every keystroke.
  };

  const handleSelect = (optionValue: string) => {
    onValueChange(optionValue);
    setIsOpen(false);
    setSearchQuery("");
    setIsFocused(false);
  };

  const handleCreateNew = (val: string) => {
    if (onCreate) {
      onCreate(val);
    } else {
      onValueChange(val);
    }
    setIsOpen(false);
    setSearchQuery("");
    setIsFocused(false);
  }

  const handleInputFocus = () => {
    setIsFocused(true);
    if (suppressFocusCloseRef.current) {
      setIsOpen(true);
      return;
    }
    // Sentinel "all" values should open with an empty query so the full list shows
    if (!value || value === "__all__" || value === "all") {
      openDropdown();
      setSearchQuery("");
      return;
    }
    setSearchQuery(displayValue);
    openDropdown();
    selectAllInputText();
  };

  const handleInputBlur = () => {
    // Never close from blur while the list is open — clicking the native
    // scrollbar always blurs the input, and that must not dismiss the menu.
    // Closing is handled by outside pointerdown / Escape / option select.
    window.setTimeout(() => {
      if (listPointerActiveRef.current || dropdownRef.current) {
        setIsFocused(Boolean(dropdownRef.current));
        return;
      }

      setIsFocused(false);

      const query = searchQueryRef.current.trim();
      if (!query) {
        setSearchQuery("");
        return;
      }

      const exact = options.find(
        (opt) =>
          opt.label.toLowerCase() === query.toLowerCase() ||
          opt.value === query,
      );
      if (exact) {
        handleSelect(exact.value);
        return;
      }
      if (filteredOptions.length === 1) {
        handleSelect(filteredOptions[0].value);
        return;
      }

      setSearchQuery("");
    }, 150);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const len = filteredOptions.length;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      if (disabled) return;
      if (!isOpen) {
        if (!searchQuery && value) {
          setSearchQuery(displayValue);
        } else if (!searchQuery) {
          setSearchQuery("");
        }
        openDropdown();
        setHighlightIndex(0);
        return;
      }
      if (len === 0) return;
      userNavigatedRef.current = true;
      setHighlightIndex((i) => Math.min(i + 1, len - 1));
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      if (disabled) return;
      if (!isOpen) {
        if (!searchQuery && value) {
          setSearchQuery(displayValue);
        } else if (!searchQuery) {
          setSearchQuery("");
        }
        openDropdown();
        const last = len > 0 ? len - 1 : 0;
        setHighlightIndex(last);
        return;
      }
      if (len === 0) return;
      userNavigatedRef.current = true;
      setHighlightIndex((i) => Math.max(i - 1, 0));
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const q = searchQuery.trim();
      const qLower = q.toLowerCase();
      // A row the user picked with arrows / hover wins over exact-match / create.
      if (isOpen && len > 0 && userNavigatedRef.current) {
        const hi = Math.min(
          Math.max(highlightIndexRef.current, 0),
          len - 1,
        );
        handleSelect(filteredOptions[hi].value);
        return;
      }
      // Prefer exact identity match (label / part nos / value).
      const exactOption = q
        ? options.find(
            (opt) =>
              opt.label.toLowerCase() === qLower ||
              String(opt.value).toLowerCase() === qLower ||
              String(opt.uiPartNo || "").toLowerCase() === qLower ||
              String(opt.uiMasterPart || "").toLowerCase() === qLower,
          )
        : undefined;
      if (exactOption) {
        handleSelect(exactOption.value);
        return;
      }
      // Create-capable fields (e.g. shelf "01"): create instead of binding a
      // partial like "10". Normal item dropdowns have no create — fall through.
      if ((allowCustom || onCreate) && q && !exactMatch) {
        handleCreateNew(q);
        return;
      }
      // Select highlighted / first filtered option (Purchase Import item, etc.).
      if (isOpen && len > 0) {
        const hi = Math.min(
          Math.max(highlightIndexRef.current, 0),
          len - 1,
        );
        handleSelect(filteredOptions[hi].value);
        return;
      }
      if (len > 0 && q) {
        handleSelect(filteredOptions[0].value);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setIsOpen(false);
      setSearchQuery("");
      setIsFocused(false);
    }
  };

  return (
    <div ref={containerRef} className={cn("relative", className)}>
      <div className="relative">
        <Input
          ref={inputRef}
          value={showSelectedPartBadges ? "" : inputValue}
          onChange={handleInputChange}
          onFocus={handleInputFocus}
          onBlur={handleInputBlur}
          onKeyDown={handleKeyDown}
          onClick={() => {
            if (disabled) return;
            if (!value || value === "__all__") {
              setSearchQuery("");
              openDropdown();
              return;
            }
            if (value && displayValue) {
              if (!isFocused) {
                setSearchQuery(displayValue);
                selectAllInputText();
              }
              openDropdown();
              return;
            }
            if (!isOpen) {
              openDropdown();
              setSearchQuery("");
            }
          }}
          placeholder={showSelectedPartBadges ? "" : placeholder}
          disabled={disabled}
          className={cn(
            "w-full h-8 text-xs",
            partCodeContext && "part-code-font font-mono",
            selectedDisplayLabelOnly && value && !isOpen && !isFocused && "truncate",
            showSelectedPartBadges && "text-transparent caret-transparent",
          )}
          {...props}
        />
        {showSelectedPartBadges && selectedOption ? (
          <div
            className="pointer-events-none absolute inset-0 z-[1] flex items-center gap-1.5 overflow-hidden bg-background px-3 rounded-md"
            aria-hidden
          >
            <PartIdentityBadges
              partNo={selectedOption.uiPartNo}
              masterPart={selectedOption.uiMasterPart}
            />
            {!selectedDisplayLabelOnly && selectedOption.description ? (
              <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                - {selectedOption.description}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {isOpen &&
        typeof window !== "undefined" &&
        createPortal(
          <div
            ref={dropdownRef}
            className="fixed z-[9999] bg-popover border border-border rounded-md shadow-lg max-h-60 overflow-x-hidden overflow-y-auto overscroll-contain searchable-select-portal"
            onPointerDown={() => {
              listPointerActiveRef.current = true;
            }}
            onWheel={(e) => {
              // Dialog scroll-lock often swallows wheel events on body portals.
              e.stopPropagation();
              e.preventDefault();
              e.currentTarget.scrollTop += e.deltaY;
            }}
            onTouchMove={(e) => {
              e.stopPropagation();
            }}
            style={{
              top: `${dropdownPosition.top}px`,
              left: `${dropdownPosition.left}px`,
              width: `${dropdownPosition.width}px`,
              maxWidth: `${dropdownPosition.width}px`,
              WebkitOverflowScrolling: "touch",
              overscrollBehavior: "contain",
            }}
          >
            {filteredOptions.length === 0 && !exactMatch && (searchQuery && (allowCustom || onCreate)) && (
              <div
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleCreateNew(searchQuery);
                }}
                className="px-3 py-2 text-xs cursor-pointer hover:bg-accent hover:text-accent-foreground transition-colors font-semibold text-primary truncate"
              >
                Add new {createLabel}: "{searchQuery}"
              </div>
            )}

            {filteredOptions.length === 0 && (!searchQuery || (!allowCustom && !onCreate)) && (
              <div className="px-3 py-2 text-xs text-muted-foreground">
                {requireSearchHint
                  ? "Type to search parts..."
                  : "No options found"}
              </div>
            )}

            {filteredOptions.length > 0 && (
              <>
                {filteredOptions.map((option, idx) => (
                  <div
                    key={option.value}
                    data-ss-option-index={idx}
                    onMouseEnter={() => setHighlightIndex(idx)}
                    onMouseDown={(e) => {
                      // Prevent input blur flicker; do not put preventDefault on
                      // the scroll container or native scrollbar dragging breaks.
                      e.preventDefault();
                      e.stopPropagation();
                      handleSelect(option.value);
                    }}
                    className={cn(
                      "flex items-center justify-between gap-1 px-3 py-2 text-xs cursor-pointer hover:bg-accent hover:text-accent-foreground transition-colors pointer-events-auto min-w-0",
                      idx === highlightIndex &&
                        "bg-accent text-accent-foreground",
                      value === option.value &&
                        idx !== highlightIndex &&
                        "bg-primary/10 text-primary",
                    )}
                  >
                    <div className="flex flex-col min-w-0 flex-1 overflow-hidden gap-0.5">
                      {option.uiPartNo || option.uiMasterPart ? (
                        <PartIdentityBadges
                          partNo={option.uiPartNo}
                          masterPart={option.uiMasterPart}
                          mutedOnParent={
                            idx === highlightIndex || value === option.value
                          }
                        />
                      ) : (
                        <span
                          className={cn(
                            "font-medium truncate",
                            partCodeContext && "part-code-font font-mono",
                          )}
                        >
                          {option.label}
                        </span>
                      )}
                      {(option.description || option.listOnlyDescription) && (
                        <span className="text-[11px] text-muted-foreground truncate">
                          {[option.description, option.listOnlyDescription]
                            .map((part) => String(part || "").trim())
                            .filter(Boolean)
                            .join(" | ")}
                        </span>
                      )}
                    </div>
                    {value === option.value && (
                      <Check className="h-3 w-3 shrink-0" />
                    )}
                  </div>
                ))}
                {showingCappedResults ? (
                  <div className="px-3 py-1.5 text-[11px] text-muted-foreground border-t">
                    Showing top {filteredOptions.length} matches — refine search for more
                  </div>
                ) : null}
                {!exactMatch && searchQuery && (allowCustom || onCreate) && (
                  <div
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleCreateNew(searchQuery);
                    }}
                    className="px-3 py-2 text-xs cursor-pointer border-t hover:bg-accent hover:text-accent-foreground transition-colors font-semibold text-primary truncate"
                  >
                    Add new {createLabel}: "{searchQuery}"
                  </div>
                )}
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
});
