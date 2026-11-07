import { cn } from "@/utils/ui";
import type { SplitLayout } from "../split-layouts";

/** The frame drawn to scale: slot 1 highlighted, slot 2 muted. */
export function LayoutPreview({
	layout,
	className,
}: {
	layout: SplitLayout;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"layout-preview bg-accent/40 relative aspect-[9/16] w-full overflow-hidden rounded-md border",
				className,
			)}
		>
			{layout.slots.map((slot, index) => (
				<div
					key={slot.label}
					data-slot={index + 1}
					className={cn(
						"absolute flex items-center justify-center text-[8px] font-medium",
						index === 0
							? "bg-primary/25 text-primary"
							: "bg-muted-foreground/20 text-muted-foreground",
					)}
					style={{
						left: `${slot.x * 100}%`,
						top: `${slot.y * 100}%`,
						width: `${slot.width * 100}%`,
						height: `${slot.height * 100}%`,
					}}
				>
					{index + 1}
				</div>
			))}
		</div>
	);
}
