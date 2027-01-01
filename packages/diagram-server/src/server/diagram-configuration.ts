/**
 * Workflow GLSP Diagram Configuration
 *
 * Type mapping and shape/edge type hints for Workflow network diagrams.
 */

import 'reflect-metadata';

import {
    DiagramConfiguration,
    GGraph,
    GNode,
    GPort,
    GLabel,
    GEdge,
    GCompartment,
    GModelElementConstructor,
    ServerLayoutKind
} from '@eclipse-glsp/server';
import { ShapeTypeHint, EdgeTypeHint } from '@eclipse-glsp/protocol';
import { injectable } from 'inversify';
import { WorkflowDiagramTypes } from '@dialogram/shared';

/**
 * Workflow-specific diagram configuration
 */
@injectable()
export class WorkflowDiagramConfiguration implements DiagramConfiguration {
    readonly typeMapping: Map<string, GModelElementConstructor>;

    /**
     * Run ELK automatically once bounds are available so initial render is laid out.
     */
    readonly layoutKind = ServerLayoutKind.MANUAL;

    /**
     * Whether the client needs to compute bounds before rendering.
     * Set to true for diagrams that need layout computation.
     */
    readonly needsClientLayout = true;

    /**
     * Whether the diagram supports animation.
     */
    readonly animatedUpdate = true;

    constructor() {
        this.typeMapping = this.createTypeMapping();
    }

    /**
     * Create the type mapping from Workflow element types to GModel constructors.
     * This maps diagram element types to their corresponding ES6 class constructors.
     */
    protected createTypeMapping(): Map<string, GModelElementConstructor> {
        const mapping = new Map<string, GModelElementConstructor>();

        // Graph container
        mapping.set(WorkflowDiagramTypes.GRAPH, GGraph);

        // Node types
        mapping.set(WorkflowDiagramTypes.NODE_ACTOR, GNode);
        mapping.set(WorkflowDiagramTypes.NODE_EXTERNAL_ACTOR, GNode);
        mapping.set(WorkflowDiagramTypes.NODE_NETWORK, GNode);
        // Structure visualization nodes
        mapping.set(WorkflowDiagramTypes.NODE_STRUCTURE_IF, GNode);
        mapping.set(WorkflowDiagramTypes.NODE_STRUCTURE_THEN, GNode);
        mapping.set(WorkflowDiagramTypes.NODE_STRUCTURE_ELSE, GNode);
        mapping.set(WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH, GNode);
        mapping.set(WorkflowDiagramTypes.NODE_GROUP, GNode);
        mapping.set(WorkflowDiagramTypes.NODE_BOUNDARY_INPUT, GNode);
        mapping.set(WorkflowDiagramTypes.NODE_BOUNDARY_OUTPUT, GNode);
        // An automaton's states
        mapping.set(WorkflowDiagramTypes.NODE_STATE, GNode);

        // Port types
        mapping.set(WorkflowDiagramTypes.PORT_INPUT, GPort);
        mapping.set(WorkflowDiagramTypes.PORT_OUTPUT, GPort);
        mapping.set(WorkflowDiagramTypes.PORT_GROUP_BOUNDARY, GPort);

        // Edge types
        mapping.set(WorkflowDiagramTypes.EDGE_CONNECTION, GEdge);
        mapping.set(WorkflowDiagramTypes.EDGE_CONNECTION_NO_ARROW, GEdge);
        // An automaton's transitions
        mapping.set(WorkflowDiagramTypes.EDGE_TRANSITION, GEdge);

        // Label types
        mapping.set(WorkflowDiagramTypes.LABEL_NAME, GLabel);
        mapping.set(WorkflowDiagramTypes.LABEL_TYPE, GLabel);
        mapping.set(WorkflowDiagramTypes.LABEL_BADGE, GLabel);
        mapping.set(WorkflowDiagramTypes.LABEL_PORT, GLabel);
        mapping.set(WorkflowDiagramTypes.LABEL_BOUNDARY_NAME, GLabel);
        mapping.set(WorkflowDiagramTypes.LABEL_BOUNDARY_TYPE, GLabel);

        // Compartment types
        mapping.set(WorkflowDiagramTypes.COMPARTMENT_HEADER, GCompartment);

        return mapping;
    }

    /**
     * Get the shape type hints that can be created via create node operations.
     */
    get shapeTypeHints(): ShapeTypeHint[] {
        return [
            // Main entity nodes (user-created, movable, deletable)
            {
                elementTypeId: WorkflowDiagramTypes.NODE_ACTOR,
                repositionable: true,
                deletable: true,
                resizable: false,
                reparentable: false
            },
            {
                elementTypeId: WorkflowDiagramTypes.NODE_NETWORK,
                repositionable: true,
                deletable: true,
                resizable: false,
                reparentable: false
            },
            {
                elementTypeId: WorkflowDiagramTypes.NODE_EXTERNAL_ACTOR,
                repositionable: true,
                deletable: true,
                resizable: false,
                reparentable: false
            },
            // Boundary ports (user-created, movable, deletable)
            {
                elementTypeId: WorkflowDiagramTypes.NODE_BOUNDARY_INPUT,
                repositionable: true,
                deletable: true,
                resizable: false,
                reparentable: false
            },
            {
                elementTypeId: WorkflowDiagramTypes.NODE_BOUNDARY_OUTPUT,
                repositionable: true,
                deletable: true,
                resizable: false,
                reparentable: false
            },
            // The frames of an `if` and a loop and the arms of an `if`:
            // movable as a whole (not the arms), sized by their members, as a
            // producer's group is. Not resizable by hand: declared resizable,
            // GLSP took a click inside one for the start of a resize, measured
            // it in the hidden model with all it holds, and wrote each port's
            // measured box (its name and hit area included) back as its size,
            // so the ports' circles grew at every click.
            {
                elementTypeId: WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH,
                repositionable: true,
                deletable: false,
                resizable: false,
                reparentable: false
            },
            {
                elementTypeId: WorkflowDiagramTypes.NODE_STRUCTURE_IF,
                repositionable: true,
                deletable: false,
                resizable: false,
                reparentable: false
            },
            {
                elementTypeId: WorkflowDiagramTypes.NODE_STRUCTURE_THEN,
                repositionable: false,
                deletable: false,
                resizable: false,
                reparentable: false
            },
            {
                elementTypeId: WorkflowDiagramTypes.NODE_STRUCTURE_ELSE,
                repositionable: false,
                deletable: false,
                resizable: false,
                reparentable: false
            },
            // A producer's group: movable as a whole, sized by its members.
            // Not resizable by hand: the frame grows when its members need it
            // (the layout, a member dragged to its edge). Declared resizable,
            // GLSP took any click on a member for the start of a resize of the
            // group, re-measured the group in the hidden model and wrote the
            // measured sizes back, so the clicked member grew. What it can
            // hold is not said here, for its type: each group says whether it
            // takes nodes (the client's `group-container-manager.ts`).
            {
                elementTypeId: WorkflowDiagramTypes.NODE_GROUP,
                repositionable: true,
                deletable: false,
                resizable: false,
                reparentable: false
            },
            // A state of an automaton: placed by hand, sized by its name.
            // Deletable for the client, which otherwise leaves it out of a
            // delete: what deleting one does is the server's to say (a
            // state the editor holds, or one the producer marked `delete`;
            // any other makes no command).
            {
                elementTypeId: WorkflowDiagramTypes.NODE_STATE,
                repositionable: true,
                deletable: true,
                resizable: false,
                reparentable: false
            }
        ];
    }

    /**
     * Get the edge type hints that can be created via create edge operations.
     */
    get edgeTypeHints(): EdgeTypeHint[] {
        return [
            {
                elementTypeId: WorkflowDiagramTypes.EDGE_CONNECTION,
                dynamic: true,
                repositionable: true,
                deletable: true,
                routable: true,
                // A network's own port is drawn as a node, its port hidden
                // inside it (diagram-client.css): the node is where a wire
                // from a network input starts and one to a network output
                // ends. The edge handler takes the node for its port.
                sourceElementTypeIds: [
                    WorkflowDiagramTypes.PORT_OUTPUT,
                    WorkflowDiagramTypes.NODE_BOUNDARY_INPUT
                ],
                targetElementTypeIds: [
                    WorkflowDiagramTypes.PORT_INPUT,
                    WorkflowDiagramTypes.NODE_BOUNDARY_OUTPUT
                ]
            },
            // A transition of an automaton: from a state to a state, with no
            // route of its own to bend and no end to move to another state
            // by hand. Drawn and deleted where the view allows it
            // (`VIEW_EDITS`); the server refuses either elsewhere.
            {
                elementTypeId: WorkflowDiagramTypes.EDGE_TRANSITION,
                dynamic: false,
                repositionable: false,
                deletable: true,
                routable: false,
                sourceElementTypeIds: [
                    WorkflowDiagramTypes.NODE_STATE
                ],
                targetElementTypeIds: [
                    WorkflowDiagramTypes.NODE_STATE
                ]
            }
        ];
    }
}
