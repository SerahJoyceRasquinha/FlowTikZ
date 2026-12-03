import { memo } from 'react';
import type { Node } from '../model/types';
import { getShapeDef, nodeBodies, nodeDecorations, nodeOutline, nodeSolids } from '../model/shapes';
import { isClosed, segsToSvgPath } from '../model/path';
import { dashArraySvg } from '../latex/styles';
import { layoutNodeText, fontCss } from './textLayout';
import { ChartView } from './ChartView';
import { CircuitOverlay, FormulaContent, MoleculeContent } from './ScienceView';
import { isCircuitKind } from '../science/physics/circuits';

interface Props {
  node: Node;
  selected: boolean;
  hidden?: boolean;
  /** The pointer is over this shape. Purely visual; never enters the model. */
  hovered?: boolean;
}

function gradientId(n: Node) {
  return `grad-${n.id}`;
}

/** Outline of the node's declared box, for symbols that have none of their own. */
function rectPath(w: number, h: number) {
  return `M 0 0 L ${w} 0 L ${w} ${h} L 0 ${h} Z`;
}

function Gradient({ node }: { node: Node }) {
  const { shading, fill, shadingColor } = node.style;
  if (shading === 'none') return null;
  const id = gradientId(node);
  if (shading === 'radial') {
    return (
      <radialGradient id={id} cx="50%" cy="50%" r="65%">
        <stop offset="0%" stopColor={fill} />
        <stop offset="100%" stopColor={shadingColor} />
      </radialGradient>
    );
  }
  const horizontal = shading === 'axis-horizontal';
  return (
    <linearGradient
      id={id}
      x1="0%"
      y1="0%"
      x2={horizontal ? '100%' : '0%'}
      y2={horizontal ? '0%' : '100%'}
    >
      <stop offset="0%" stopColor={fill} />
      <stop offset="100%" stopColor={shadingColor} />
    </linearGradient>
  );
}

export const ShapeView = memo(function ShapeView({
  node,
  selected,
  hidden,
  hovered,
}: Props) {
  // A shape with corrupt styling is skipped rather than allowed to throw; the
  // generator reports it as an error in the issues list.
  if (!node || !node.style || !node.textStyle) return null;
  if (node.kind === 'chart' && node.chart) {
    return (
      <g
        transform={`translate(${node.x} ${node.y})`}
        opacity={hidden ? 0 : 1}
        data-object-id={node.id}
        data-kind="chart"
      >
        {!hidden && (
          <rect data-ui="1" data-hit="shape" x={0} y={0} width={Math.max(0, node.w)} height={Math.max(0, node.h)} fill="transparent" pointerEvents="all" />
        )}
        <ChartView spec={node.chart} w={node.w} h={node.h} />
        {(hovered || selected) && !hidden && (
          <rect
            data-ui="1"
            x={0}
            y={0}
            width={node.w}
            height={node.h}
            fill="none"
            stroke="var(--select)"
            strokeOpacity={selected ? 0.35 : 0.75}
            strokeWidth={1.5}
            strokeDasharray="5 4"
            pointerEvents="none"
          />
        )}
      </g>
    );
  }
  if (node.kind === 'ink') return <InkView node={node} selected={selected} hidden={hidden} hovered={hovered} />;
  const typeset = node.science?.type === 'math' || node.science?.type === 'chem' || node.science?.type === 'molecule';
  if (typeset) {
    const st = node.style;
    const stroked = node.science?.type !== 'molecule' && st.strokeStyle !== 'none' && st.strokeWidth > 0;
    return (
      <g
        transform={`translate(${node.x} ${node.y}) rotate(${node.rotation} ${node.w / 2} ${node.h / 2})`}
        opacity={hidden ? 0 : st.opacity}
        data-object-id={node.id}
        data-kind={node.kind}
      >
        {!hidden && (
          <rect data-ui="1" data-hit="shape" x={0} y={0} width={Math.max(0, node.w)} height={Math.max(0, node.h)} fill="transparent" pointerEvents="all" />
        )}
        {(st.fillOpacity > 0 || stroked) && (
          <rect
            x={0}
            y={0}
            width={node.w}
            height={node.h}
            fill={st.fillOpacity > 0 ? st.fill : 'none'}
            fillOpacity={st.fillOpacity}
            stroke={stroked ? st.stroke : 'none'}
            strokeWidth={stroked ? st.strokeWidth : 0}
            strokeDasharray={stroked ? dashArraySvg(st.strokeStyle, st.strokeWidth).dasharray : undefined}
          />
        )}
        {node.science?.type === 'molecule' ? <MoleculeContent node={node} /> : <FormulaContent node={node} />}
        {(hovered || selected) && !hidden && (
          <rect data-ui="1" x={0} y={0} width={node.w} height={node.h} fill="none" stroke="var(--select)" strokeOpacity={selected ? 0.35 : 0.75} strokeWidth={1.5} strokeDasharray="5 4" pointerEvents="none" />
        )}
      </g>
    );
  }
  const def = getShapeDef(node.kind);
  const bodies = nodeBodies(node);
  const solids = nodeSolids(node);
  const outline = nodeOutline(node);
  const decorations = nodeDecorations(node);
  const closed = isClosed(outline);
  const textOnly = def.noOutline && closed;

  const s = node.style;
  const dash = dashArraySvg(s.strokeStyle, s.strokeWidth);
  const strokeVisible = s.strokeStyle !== 'none' && s.strokeWidth > 0;
  const fillValue =
    s.shading !== 'none' ? `url(#${gradientId(node)})` : textOnly ? 'none' : s.fill;

  const layout = layoutNodeText(node);
  const font = fontCss(node);
  const d = segsToSvgPath(outline);

  const strokeProps = {
    stroke: strokeVisible ? s.stroke : 'none',
    strokeWidth: strokeVisible ? s.strokeWidth : 0,
    strokeOpacity: s.strokeOpacity,
    strokeDasharray: dash.dasharray,
    strokeLinecap: (dash.linecap === 'round' ? 'round' : 'butt') as 'round' | 'butt',
    strokeLinejoin: 'round' as const,
  };

  return (
    <g
      transform={`translate(${node.x} ${node.y}) rotate(${node.rotation} ${node.w / 2} ${
        node.h / 2
      })`}
      opacity={hidden ? 0 : s.opacity}
      data-object-id={node.id}
      data-kind={node.kind}
    >
      {s.shading !== 'none' && (
        <defs>
          <Gradient node={node} />
        </defs>
      )}

      {s.shadow && !textOnly && (
        <path d={d} transform="translate(3 3)" fill="#000000" opacity={0.22} />
      )}

      {/*
        Interactive body.

        A shape is grabbed anywhere inside it, not just on its stroke - which
        matters most for the shapes that have no fill to hit: a text label, an
        annotation bracket, or anything the user has set to transparent. The
        fat transparent stroke does the same favour for the outline itself, so
        a hairline border is still comfortable to click.

        Marked data-ui so the SVG exporter strips it: it is editor chrome, not
        part of the drawing.
      */}
      {!hidden && (
        closed && !textOnly ? (
          <path
            data-ui="1"
            data-hit="shape"
            d={d}
            fill="transparent"
            stroke="transparent"
            strokeWidth={Math.max(6, s.strokeWidth * 3)}
            strokeLinejoin="round"
            pointerEvents="all"
          />
        ) : (
          <rect
            data-ui="1"
            data-hit="shape"
            x={0}
            y={0}
            width={Math.max(0, node.w)}
            height={Math.max(0, node.h)}
            fill="transparent"
            pointerEvents="all"
          />
        )
      )}

      {!textOnly && (
        <path
          d={d}
          fill={closed ? fillValue : 'none'}
          fillOpacity={s.shading !== 'none' ? 1 : s.fillOpacity}
          {...strokeProps}
        />
      )}

      {bodies.map((b, i) => (
        <path key={`b${i}`} d={segsToSvgPath(b)} fill={s.fill} fillOpacity={s.fillOpacity} {...strokeProps} />
      ))}

      {decorations.map((dec, i) => (
        <path
          key={i}
          d={segsToSvgPath(dec)}
          fill="none"
          {...strokeProps}
        />
      ))}

      {solids.map((b, i) => (
        <path key={`s${i}`} d={segsToSvgPath(b)} fill={s.stroke} fillOpacity={s.strokeOpacity} stroke="none" />
      ))}

      {isCircuitKind(node.kind) && <CircuitOverlay node={node} />}

      {layout && (
        <text
          x={layout.x}
          y={layout.firstBaseline}
          textAnchor={layout.textAnchor}
          fill={node.textStyle.color}
          style={{
            fontFamily: font.fontFamily,
            fontSize: font.fontSize,
            fontWeight: font.fontWeight,
            fontStyle: font.fontStyle,
            textDecoration: font.textDecoration,
            whiteSpace: 'pre',
            userSelect: 'none',
          }}
        >
          {layout.lines.map((line, i) => (
            <tspan
              key={i}
              x={layout.x}
              y={layout.firstBaseline + i * layout.lineHeight}
            >
              {line === '' ? ' ' : line}
            </tspan>
          ))}
        </text>
      )}

      {/*
        Hover tracks the real outline, so it reads as "this shape" rather than
        "something around here". Selection is a box plus handles, so the two
        states differ in form and not only in colour.
      */}
      {hovered && !hidden && (
        <path
          data-ui="1"
          d={textOnly || !closed ? rectPath(node.w, node.h) : d}
          fill="none"
          stroke="var(--select)"
          strokeOpacity={0.75}
          strokeWidth={Math.max(2.4, s.strokeWidth * 1.7)}
          strokeLinejoin="round"
          strokeDasharray={textOnly ? '5 4' : undefined}
          pointerEvents="none"
        />
      )}

      {selected && node.locked && (
        <rect
          data-ui="1"
          x={-2}
          y={-2}
          width={node.w + 4}
          height={node.h + 4}
          fill="none"
          stroke="var(--signal)"
          strokeWidth={1}
          strokeDasharray="3 3"
        />
      )}
    </g>
  );
});

/**
 * A freehand stroke: one open path with round caps and joins, never filled.
 * The hit target is a fat invisible copy of the same line, so the stroke is
 * picked where it is drawn and not across its empty bounding box.
 */
function InkView({ node, selected, hidden, hovered }: Props) {
  const s = node.style;
  const d = segsToSvgPath(nodeOutline(node));
  const visible = s.strokeStyle !== 'none' && s.strokeWidth > 0;
  const dash = dashArraySvg(s.strokeStyle, s.strokeWidth);
  return (
    <g
      transform={`translate(${node.x} ${node.y}) rotate(${node.rotation} ${node.w / 2} ${node.h / 2})`}
      opacity={hidden ? 0 : s.opacity}
      data-object-id={node.id}
      data-kind="ink"
    >
      {!hidden && (
        <path data-ui="1" data-hit="shape" d={d} fill="none" stroke="transparent" strokeWidth={Math.max(10, s.strokeWidth + 8)} strokeLinecap="round" strokeLinejoin="round" pointerEvents="stroke" />
      )}
      {(hovered || selected) && !hidden && (
        <path data-ui="1" d={d} fill="none" stroke="var(--select)" strokeOpacity={selected ? 0.45 : 0.7} strokeWidth={s.strokeWidth + 5} strokeLinecap="round" strokeLinejoin="round" pointerEvents="none" />
      )}
      <path
        d={d}
        fill="none"
        stroke={visible ? s.stroke : 'none'}
        strokeWidth={visible ? s.strokeWidth : 0}
        strokeOpacity={s.strokeOpacity}
        strokeDasharray={dash.dasharray}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
  );
}
