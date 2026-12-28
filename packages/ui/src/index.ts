/**
 * @studio-pulse/ui — design tokens, React primitives and lightweight SVG charts.
 * Import `@studio-pulse/ui/styles.css` once at the app root.
 */

export { BellButton } from './uistacks/bell-button';
export { PriorityIcon } from './uistacks/priority-icon';
export { PasswordInput } from './uistacks/password-input';
export { cx } from './cx';
export { BrandMark } from './BrandMark';
export { Button, IconButton, Spinner } from './Button';
export type { ButtonProps, ButtonSize, ButtonVariant, IconButtonProps } from './Button';
export { Checkbox, Field, SegmentedControl, Select, Switch, Tabs, TextArea, TextInput } from './controls';
export type {
  CheckboxProps,
  FieldProps,
  SegmentedControlProps,
  SegmentedOption,
  SelectOption,
  SelectProps,
  SwitchProps,
  TextAreaProps,
  TextInputProps,
} from './controls';
export { Badge, Banner, Card, EmptyState, Kbd, Skeleton, SkeletonLines, StatusDot } from './layout';
export type { BadgeTone, BannerProps, BannerTone, CardProps, StatusTone } from './layout';
export { Dialog, InfoTip, Menu, Tooltip, placeFloating } from './overlay';
export { Separator, type SeparatorProps } from './Separator';
export type { AnchorRect, DialogProps, MenuItem, MenuProps, MenuTriggerProps, Placement, TooltipProps } from './overlay';
export { AreaChart, BarList, ChartTooltip, ColumnChart, Legend, StatGrid, StatTile, Swatch, TimelineStrip } from './charts';
export type {
  AreaChartProps,
  AreaDatum,
  BarListProps,
  BarListRow,
  BarListSegment,
  ChartTooltipContent,
  ChartTooltipRow,
  ColumnChartProps,
  ColumnDatum,
  ColumnSegment,
  LegendItem,
  MarkVariant,
  StatTileProps,
  TimelineItem,
  TimelineStripProps,
  TimelineTick,
  TooltipAnchor,
} from './charts';
export { StackedAreaChart } from './StackedAreaChart';
export type { StackedAreaChartProps, StackedAreaDatum, StackedAreaSeries } from './StackedAreaChart';
export { durationTicks, formatAxisDuration, timelineTicks, timelineWindow } from './scales';
export { assignApplicationColors, BAR_COLOR, colorFor, OTHER_COLOR, SERIES_COLORS, SERIES_SLOT_COUNT, STACK_SHADES, TOTAL_COLOR } from './seriesColors';
export type { ColorCandidate } from './seriesColors';
export * from './icons';
export { ActivityGrid } from './ActivityGrid';
export {
  isSidebarShortcut, isTypingTarget, navItemOpen, parseSidebarPrefs, shortcutHint,
  SidebarAlert, SidebarFrame, SidebarNav, SidebarProfile, SidebarRetry, SidebarTip, useSidebar,
} from './sidebar';
export type { NavItem, NavSubItem, SidebarControls } from './sidebar';
export { SearchInput, type SearchInputProps } from './uistacks/search-input';
export { Progress, type ProgressProps } from './uistacks/progress';
export { AppearancePanel, type AppearancePanelProps } from './AppearancePanel';
export { DEFAULT_APPEARANCE, parseAppearance, TEXT_SIZE, useAppearance, useApplyAppearance, useDeviceTheme } from './appearance';
export type { Appearance, Density, ThemeChoice } from './appearance';
export { CopyText, PanelRow, SplitPanel } from './panel';
export { storePreference, usePreference } from './prefs';
export { nextSetupTask, parseSkipped, SetupChecklist, Stepper, withoutSkipped, type SetupTask } from './setup';
