/**
 * Plain-language glossary shown with the glossary key (g) and linked from the keys overlay (?).
 * Add a term by appending an entry. Keep each definition to one or two sentences a newcomer can read without
 * robotics background, and say where the term shows up in Robo-Pi when that helps.
 */
export interface GlossaryEntry {
	term: string;
	definition: string;
}

export const GLOSSARY: readonly GlossaryEntry[] = [
	{
		term: "TCP",
		definition:
			"Tool center point: the tip of the gripper, the point the robot moves when you command a position. Shown as x y z in metres.",
	},
	{
		term: "End effector",
		definition: "Whatever sits at the end of the arm and touches the world, usually a gripper. Its tip is the TCP.",
	},
	{
		term: "ee_delta",
		definition: "An action that moves the end effector by a small offset from where it is now, for example +4 cm up.",
	},
	{
		term: "ee_pose",
		definition: "An action that moves the end effector to an absolute position and orientation in the world.",
	},
	{
		term: "joint_position",
		definition: "An action that sets each arm joint to a target angle instead of naming a gripper position.",
	},
	{
		term: "Receipt",
		definition:
			"What the simulator measured after an action: whether it executed, the control steps it took and the new observation.",
	},
	{
		term: "Proposal",
		definition:
			"An action a Tool suggested. Submitting it with proposal_id links the action back to the robot.call that produced it.",
	},
	{
		term: "Observation",
		definition: "One snapshot of the robot's sensors: camera frames, depth and joint readings at a moment in time.",
	},
	{
		term: "Control step",
		definition:
			"One tick of the simulator's controller. Receipts count them, so you can see how long an action ran and whether it was late.",
	},
	{
		term: "Standard vs Realtime",
		definition:
			"In a Standard task the world waits while the model thinks. In a Realtime task the world keeps moving, so slow decisions cost time.",
	},
	{
		term: "Verifier / reward",
		definition:
			"The task's own checker. After the trial it scores the final state, for example reward 1.0 when the fish is on the board.",
	},
	{
		term: "Skill / method",
		definition:
			"A short written procedure the model can read before acting, such as grasp-transport/06 verify the lift. A Skill groups methods.",
	},
	{
		term: "Tool",
		definition:
			"A Python function the model can call from a cell, such as a policy, a geometry helper or a perception model.",
	},
	{
		term: "robot.call",
		definition: "How a Python cell calls a Tool by name. Each call is recorded in tool-calls.jsonl with its call_id.",
	},
	{
		term: "Python cell",
		definition:
			"One block of code the model runs in a persistent Python kernel. Cells observe, call Tools and submit actions.",
	},
	{
		term: "VLA",
		definition: "Vision-language-action model: reads camera images and an instruction and outputs robot actions.",
	},
	{
		term: "VLN",
		definition:
			"Vision-language navigation: chooses where a mobile robot should drive next from images and an instruction.",
	},
	{
		term: "WAM",
		definition:
			"World action model: predicts what happens after each candidate action so the best one can be picked.",
	},
	{
		term: "RL policy",
		definition:
			"A controller trained by reinforcement learning that maps the current state straight to the next action.",
	},
	{
		term: "SAM3 / grounding",
		definition:
			"Grounding finds a named object in an image. SAM3 is the segmentation model Robo-Pi can use for it; saved masks work without it.",
	},
	{
		term: "EFE",
		definition:
			"Embodied First Exam: the benchmark of simulated robot tasks that live trials run against, each with its own verifier.",
	},
	{
		term: "Harbor",
		definition: "The job runner that starts each EFE task in a container, runs the agent and collects the results.",
	},
	{
		term: "Model profile",
		definition:
			"A named model deployment in models.json, such as gemini. It lists the environment variables that hold its address and key.",
	},
	{
		term: "Skill group",
		definition:
			"A folder of related methods with a SKILL.md index, such as grasp-transport. Its description says when the model should open it.",
	},
	{
		term: "When to read",
		definition:
			"The one-line situation next to each method in its group's index. The model picks a method by matching it to what it sees.",
	},
	{
		term: "Skill reading",
		definition:
			"Whether the model must read a method before its first action (required), may read one (on_demand) or reads none (off).",
	},
	{
		term: "Project bundle",
		definition:
			"Your own Skill (a folder with SKILL.md) or Tool (a folder with tools.py), added to a run with --skill DIR or --tool DIR.",
	},
	{
		term: "JSON schema",
		definition:
			"The description of a Tool's arguments: their names, types and which are required. Calls that do not match it are refused.",
	},
	{
		term: "Requires",
		definition:
			"Capabilities a robot must declare before a Tool appears in a trial. solve_ik only shows up when the robot offers kinematics.",
	},
	{
		term: "SNAPSHOT.json",
		definition:
			"The provenance record of the packaged Skills: where they came from, which commit, and what Robo-Pi adapted.",
	},
	{
		term: "Selection",
		definition:
			"Which Skills, Tools and model profile the next run uses, written as prepare flags such as --exclude-skill or --profile.",
	},
	{
		term: "Trial",
		definition:
			"One attempt at one task: the model's transcript, every cell, call and receipt, and the verifier's score.",
	},
	{
		term: "Live trial",
		definition:
			"A trial watched while it runs with robo-pi watch DIR. It reads the same files as replay as they grow, and watching never changes the run.",
	},
	{
		term: "Evaluation trial",
		definition:
			"A scored run of a task. Nobody may steer it while it runs, because help from outside would change its score, so the live view is read-only.",
	},
	{
		term: "Budgets",
		definition:
			"The limits a trial runs under: control steps, images per model request, input tokens per request, wall-clock time and resets. Shown as bars in the live view.",
	},
	{
		term: "Input tokens",
		definition:
			"The size of what one model request sends: instructions, transcript and images. The model profile caps it with max_input_tokens.",
	},
	{
		term: "Wall clock / cutoff",
		definition:
			"Real time since the trial started. When it reaches the cutoff (cutoff_seconds), the harness stops the trial.",
	},
	{
		term: "Reset",
		definition:
			"Starting the task's episode over from its first state. A task allows a fixed number; many allow none.",
	},
];
