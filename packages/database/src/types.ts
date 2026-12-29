/**
 * Hand-written Postgres types for the Studio Pulse Supabase project.
 *
 * Source of truth: `supabase/migrations/*.sql`. The layout follows `supabase gen types typescript`
 * so the file can be regenerated later without changing callers, with three deliberate
 * refinements the generator cannot infer:
 *
 * - text columns constrained by `CHECK (col IN (...))` are typed as their literal union
 *   (`time_entries.kind`, `end_reason`, `source`);
 * - columns of `RETURNS TABLE` functions carry their real nullability and, where the function body
 *   fixes them, literal values (`sync_time_entries` → `entry_id`, `status`, `detail`;
 *   `analytics_time_summary` → `dimension`, and its `p_bucket` argument);
 * - functions that only run as triggers are omitted (they cannot be called through the API).
 *
 * `Insert` / `Update` describe the table shape, exactly like generated types: the column-level
 * GRANTs in the migrations decide what the `authenticated` role may actually write, and RLS
 * decides which rows. `src/schema.ts` cross-checks every table, column, enum, relationship and
 * function here against a runtime description that `tests/unit/database/schema.test.ts` compares
 * with the migrations applied to a real Postgres (PGlite).
 */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      notification_preferences: {
        Row: {
          workspace_id: string;
          user_id: string;
          config: Json;
          updated_at: string;
        };
        Insert: {
          workspace_id: string;
          user_id?: string;
          config?: Json;
          updated_at?: string;
        };
        Update: {
          workspace_id?: string;
          user_id?: string;
          config?: Json;
          updated_at?: string;
        };
        Relationships: [
          { foreignKeyName: 'notification_preferences_user_id_fkey'; columns: ['user_id']; isOneToOne: false; referencedRelation: 'profiles'; referencedColumns: ['id']; },
          { foreignKeyName: 'notification_preferences_workspace_id_fkey'; columns: ['workspace_id']; isOneToOne: false; referencedRelation: 'workspaces'; referencedColumns: ['id']; },
        ];
      };
      workspace_automation_settings: {
        Row: {
          workspace_id: string;
          enabled: boolean;
          events_enabled: boolean;
          reminders_enabled: boolean;
          digests_enabled: boolean;
          updated_at: string;
        };
        Insert: {
          workspace_id: string;
          enabled?: boolean;
          events_enabled?: boolean;
          reminders_enabled?: boolean;
          digests_enabled?: boolean;
          updated_at?: string;
        };
        Update: {
          workspace_id?: string;
          enabled?: boolean;
          events_enabled?: boolean;
          reminders_enabled?: boolean;
          digests_enabled?: boolean;
          updated_at?: string;
        };
        Relationships: [
          { foreignKeyName: 'workspace_automation_settings_workspace_id_fkey'; columns: ['workspace_id']; isOneToOne: true; referencedRelation: 'workspaces'; referencedColumns: ['id']; },
        ];
      };
      notifications: {
        Row: {
          id: string;
          workspace_id: string;
          recipient_id: string;
          kind: 'assigned' | 'review' | 'completed' | 'due_soon' | 'due_today' | 'overdue' | 'awaiting_review' | 'inactive' | 'daily' | 'weekly';
          title: string;
          task_id: string | null;
          project_id: string | null;
          payload: Json;
          created_at: string;
          read_at: string | null;
        };
        Insert: {
          id: string;
          workspace_id: string;
          recipient_id: string;
          kind: 'assigned' | 'review' | 'completed' | 'due_soon' | 'due_today' | 'overdue' | 'awaiting_review' | 'inactive' | 'daily' | 'weekly';
          title: string;
          task_id?: string | null;
          project_id?: string | null;
          payload?: Json;
          created_at?: string;
          read_at?: string | null;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          recipient_id?: string;
          kind?: 'assigned' | 'review' | 'completed' | 'due_soon' | 'due_today' | 'overdue' | 'awaiting_review' | 'inactive' | 'daily' | 'weekly';
          title?: string;
          task_id?: string | null;
          project_id?: string | null;
          payload?: Json;
          created_at?: string;
          read_at?: string | null;
        };
        Relationships: [
          { foreignKeyName: 'notifications_project_id_fkey'; columns: ['project_id']; isOneToOne: false; referencedRelation: 'projects'; referencedColumns: ['id']; },
          { foreignKeyName: 'notifications_recipient_id_fkey'; columns: ['recipient_id']; isOneToOne: false; referencedRelation: 'profiles'; referencedColumns: ['id']; },
          { foreignKeyName: 'notifications_task_id_fkey'; columns: ['task_id']; isOneToOne: false; referencedRelation: 'tasks'; referencedColumns: ['id']; },
          { foreignKeyName: 'notifications_workspace_id_fkey'; columns: ['workspace_id']; isOneToOne: false; referencedRelation: 'workspaces'; referencedColumns: ['id']; },
        ];
      };
      profiles: {
        Row: {
          id: string;
          display_name: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          display_name: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          display_name?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'profiles_id_fkey';
            columns: ['id'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      workspaces: {
        Row: {
          id: string;
          name: string;
          time_entry_visibility: Database['public']['Enums']['time_entry_visibility'];
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          time_entry_visibility?: Database['public']['Enums']['time_entry_visibility'];
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          time_entry_visibility?: Database['public']['Enums']['time_entry_visibility'];
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'workspaces_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      workspace_members: {
        Row: {
          workspace_id: string;
          user_id: string;
          role: Database['public']['Enums']['workspace_role'];
          status: Database['public']['Enums']['membership_status'];
          joined_at: string;
          updated_at: string;
        };
        Insert: {
          workspace_id: string;
          user_id: string;
          role?: Database['public']['Enums']['workspace_role'];
          status?: Database['public']['Enums']['membership_status'];
          joined_at?: string;
          updated_at?: string;
        };
        Update: {
          workspace_id?: string;
          user_id?: string;
          role?: Database['public']['Enums']['workspace_role'];
          status?: Database['public']['Enums']['membership_status'];
          joined_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'workspace_members_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'workspace_members_workspace_id_fkey';
            columns: ['workspace_id'];
            isOneToOne: false;
            referencedRelation: 'workspaces';
            referencedColumns: ['id'];
          },
        ];
      };
      workspace_invitations: {
        Row: {
          id: string;
          workspace_id: string;
          email: string;
          role: Database['public']['Enums']['workspace_role'];
          token_hash: string;
          invited_by: string | null;
          expires_at: string;
          accepted_at: string | null;
          accepted_by: string | null;
          revoked_at: string | null;
          created_at: string;
          tries: number;
          guess_hash: string | null;
          guessed_in: number | null;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          email: string;
          role?: Database['public']['Enums']['workspace_role'];
          token_hash: string;
          invited_by?: string | null;
          expires_at?: string;
          accepted_at?: string | null;
          accepted_by?: string | null;
          revoked_at?: string | null;
          created_at?: string;
          tries?: number;
          guess_hash?: string | null;
          guessed_in?: number | null;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          email?: string;
          role?: Database['public']['Enums']['workspace_role'];
          token_hash?: string;
          invited_by?: string | null;
          expires_at?: string;
          accepted_at?: string | null;
          accepted_by?: string | null;
          revoked_at?: string | null;
          created_at?: string;
          tries?: number;
          guess_hash?: string | null;
          guessed_in?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'workspace_invitations_accepted_by_fkey';
            columns: ['accepted_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'workspace_invitations_invited_by_fkey';
            columns: ['invited_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'workspace_invitations_workspace_id_fkey';
            columns: ['workspace_id'];
            isOneToOne: false;
            referencedRelation: 'workspaces';
            referencedColumns: ['id'];
          },
        ];
      };
      projects: {
        Row: {
          id: string;
          workspace_id: string;
          name: string;
          description: string;
          status: Database['public']['Enums']['project_status'];
          created_by: string | null;
          created_at: string;
          updated_at: string;
          lead_id: string | null;
          start_date: string | null;
          due_date: string | null;
          version: number;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          name: string;
          description?: string;
          status?: Database['public']['Enums']['project_status'];
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
          lead_id?: string | null;
          start_date?: string | null;
          due_date?: string | null;
          version?: number;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          name?: string;
          description?: string;
          status?: Database['public']['Enums']['project_status'];
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
          lead_id?: string | null;
          start_date?: string | null;
          due_date?: string | null;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'projects_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'projects_lead_id_fkey';
            columns: ['lead_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'projects_workspace_id_fkey';
            columns: ['workspace_id'];
            isOneToOne: false;
            referencedRelation: 'workspaces';
            referencedColumns: ['id'];
          },
        ];
      };
      tasks: {
        Row: {
          id: string;
          workspace_id: string;
          project_id: string | null;
          title: string;
          description: string;
          status: Database['public']['Enums']['task_status'];
          priority: Database['public']['Enums']['task_priority'];
          assignee_id: string | null;
          created_by: string | null;
          due_date: string | null;
          start_date: string | null;
          estimated_minutes: number | null;
          completed_at: string | null;
          created_at: string;
          updated_at: string;
          version: number;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          project_id?: string | null;
          title: string;
          description?: string;
          status?: Database['public']['Enums']['task_status'];
          priority?: Database['public']['Enums']['task_priority'];
          assignee_id?: string | null;
          created_by?: string | null;
          due_date?: string | null;
          start_date?: string | null;
          estimated_minutes?: number | null;
          completed_at?: string | null;
          created_at?: string;
          updated_at?: string;
          version?: number;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          project_id?: string | null;
          title?: string;
          description?: string;
          status?: Database['public']['Enums']['task_status'];
          priority?: Database['public']['Enums']['task_priority'];
          assignee_id?: string | null;
          created_by?: string | null;
          due_date?: string | null;
          start_date?: string | null;
          estimated_minutes?: number | null;
          completed_at?: string | null;
          created_at?: string;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'tasks_assignee_id_fkey';
            columns: ['assignee_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'tasks_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'tasks_project_id_workspace_id_fkey';
            columns: ['project_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'projects';
            referencedColumns: ['id', 'workspace_id'];
          },
          {
            foreignKeyName: 'tasks_workspace_id_fkey';
            columns: ['workspace_id'];
            isOneToOne: false;
            referencedRelation: 'workspaces';
            referencedColumns: ['id'];
          },
        ];
      };
      notes: {
        Row: {
          id: string;
          workspace_id: string;
          owner_id: string;
          project_id: string | null;
          title: string;
          body: string;
          visibility: Database['public']['Enums']['note_visibility'];
          pinned: boolean;
          version: number;
          created_at: string;
          updated_at: string;
          archived_at: string | null;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          owner_id?: string;
          project_id?: string | null;
          title?: string;
          body?: string;
          visibility?: Database['public']['Enums']['note_visibility'];
          pinned?: boolean;
          version?: number;
          created_at?: string;
          updated_at?: string;
          archived_at?: string | null;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          owner_id?: string;
          project_id?: string | null;
          title?: string;
          body?: string;
          visibility?: Database['public']['Enums']['note_visibility'];
          pinned?: boolean;
          version?: number;
          created_at?: string;
          updated_at?: string;
          archived_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'notes_owner_id_fkey';
            columns: ['owner_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'notes_project_id_workspace_id_fkey';
            columns: ['project_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'projects';
            referencedColumns: ['id', 'workspace_id'];
          },
          {
            foreignKeyName: 'notes_workspace_id_fkey';
            columns: ['workspace_id'];
            isOneToOne: false;
            referencedRelation: 'workspaces';
            referencedColumns: ['id'];
          },
        ];
      };
      time_entries: {
        Row: {
          id: string;
          workspace_id: string;
          user_id: string;
          device_id: string;
          application_id: string;
          application_name: string;
          kind: 'active' | 'idle';
          started_at: string;
          ended_at: string;
          active_ms: number;
          idle_ms: number;
          end_reason: TimeEntryEndReason;
          source: 'automatic';
          project_id: string | null;
          task_id: string | null;
          local_revision: number;
          recorded_at: string;
          created_at: string;
        };
        Insert: {
          id: string;
          workspace_id: string;
          user_id?: string;
          device_id: string;
          application_id: string;
          application_name: string;
          kind: 'active' | 'idle';
          started_at: string;
          ended_at: string;
          active_ms: number;
          idle_ms: number;
          end_reason: TimeEntryEndReason;
          source?: 'automatic';
          project_id?: string | null;
          task_id?: string | null;
          local_revision?: number;
          recorded_at: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          user_id?: string;
          device_id?: string;
          application_id?: string;
          application_name?: string;
          kind?: 'active' | 'idle';
          started_at?: string;
          ended_at?: string;
          active_ms?: number;
          idle_ms?: number;
          end_reason?: TimeEntryEndReason;
          source?: 'automatic';
          project_id?: string | null;
          task_id?: string | null;
          local_revision?: number;
          recorded_at?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'time_entries_project_id_workspace_id_fkey';
            columns: ['project_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'projects';
            referencedColumns: ['id', 'workspace_id'];
          },
          {
            foreignKeyName: 'time_entries_task_id_workspace_id_fkey';
            columns: ['task_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'tasks';
            referencedColumns: ['id', 'workspace_id'];
          },
          {
            foreignKeyName: 'time_entries_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'time_entries_workspace_id_fkey';
            columns: ['workspace_id'];
            isOneToOne: false;
            referencedRelation: 'workspaces';
            referencedColumns: ['id'];
          },
        ];
      };
      live_activity: {
        /** The five interval columns are all set, or all null when that device isn't recording. */
        Row: {
          id: string;
          user_id: string;
          device_id: string;
          workspace_id: string;
          entry_id: string | null;
          application_id: string | null;
          application_name: string | null;
          kind: 'active' | 'idle' | null;
          started_at: string | null;
          uploaded_at: string | null;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          device_id: string;
          workspace_id: string;
          entry_id?: string | null;
          application_id?: string | null;
          application_name?: string | null;
          kind?: 'active' | 'idle' | null;
          started_at?: string | null;
          uploaded_at?: string | null;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          device_id?: string;
          workspace_id?: string;
          entry_id?: string | null;
          application_id?: string | null;
          application_name?: string | null;
          kind?: 'active' | 'idle' | null;
          started_at?: string | null;
          uploaded_at?: string | null;
          updated_at?: string;
        };
        Relationships: [
          { foreignKeyName: 'live_activity_user_id_fkey'; columns: ['user_id']; isOneToOne: false; referencedRelation: 'profiles'; referencedColumns: ['id']; },
          { foreignKeyName: 'live_activity_workspace_id_fkey'; columns: ['workspace_id']; isOneToOne: false; referencedRelation: 'workspaces'; referencedColumns: ['id']; },
        ];
      };
      task_subtasks: {
        Row: {
          id: string;
          workspace_id: string;
          task_id: string;
          title: string;
          done: boolean;
          position: number;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          task_id: string;
          title: string;
          done?: boolean;
          position?: number;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          task_id?: string;
          title?: string;
          done?: boolean;
          position?: number;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'task_subtasks_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'task_subtasks_task_id_workspace_id_fkey';
            columns: ['task_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'tasks';
            referencedColumns: ['id', 'workspace_id'];
          },
          {
            foreignKeyName: 'task_subtasks_workspace_id_fkey';
            columns: ['workspace_id'];
            isOneToOne: false;
            referencedRelation: 'workspaces';
            referencedColumns: ['id'];
          },
        ];
      };
      task_comments: {
        Row: {
          id: string;
          workspace_id: string;
          task_id: string;
          author_id: string;
          body: string;
          created_at: string;
          updated_at: string;
          edited_at: string | null;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          task_id: string;
          author_id?: string;
          body: string;
          created_at?: string;
          updated_at?: string;
          edited_at?: string | null;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          task_id?: string;
          author_id?: string;
          body?: string;
          created_at?: string;
          updated_at?: string;
          edited_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'task_comments_author_id_fkey';
            columns: ['author_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'task_comments_task_id_workspace_id_fkey';
            columns: ['task_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'tasks';
            referencedColumns: ['id', 'workspace_id'];
          },
          {
            foreignKeyName: 'task_comments_workspace_id_fkey';
            columns: ['workspace_id'];
            isOneToOne: false;
            referencedRelation: 'workspaces';
            referencedColumns: ['id'];
          },
        ];
      };
      project_milestones: {
        Row: {
          id: string;
          workspace_id: string;
          project_id: string;
          title: string;
          description: string;
          /** Internal to the studio: never part of a client report. */
          internal_notes: string;
          status: Database['public']['Enums']['milestone_status'];
          target_date: string | null;
          /** The responsible member. */
          owner_id: string | null;
          position: number;
          /** Set by the database when the status becomes `completed`. */
          completed_at: string | null;
          archived_at: string | null;
          created_by: string | null;
          version: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          project_id: string;
          title: string;
          description?: string;
          internal_notes?: string;
          status?: Database['public']['Enums']['milestone_status'];
          target_date?: string | null;
          owner_id?: string | null;
          position?: number;
          completed_at?: string | null;
          archived_at?: string | null;
          created_by?: string | null;
          version?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          project_id?: string;
          title?: string;
          description?: string;
          internal_notes?: string;
          status?: Database['public']['Enums']['milestone_status'];
          target_date?: string | null;
          owner_id?: string | null;
          position?: number;
          completed_at?: string | null;
          archived_at?: string | null;
          created_by?: string | null;
          version?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'project_milestones_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'project_milestones_owner_id_fkey';
            columns: ['owner_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'project_milestones_project_id_workspace_id_fkey';
            columns: ['project_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'projects';
            referencedColumns: ['id', 'workspace_id'];
          },
        ];
      };
      project_milestone_tasks: {
        Row: {
          milestone_id: string;
          task_id: string;
          workspace_id: string;
          created_at: string;
        };
        Insert: {
          milestone_id: string;
          task_id: string;
          workspace_id: string;
          created_at?: string;
        };
        Update: {
          milestone_id?: string;
          task_id?: string;
          workspace_id?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'project_milestone_tasks_milestone_id_workspace_id_fkey';
            columns: ['milestone_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'project_milestones';
            referencedColumns: ['id', 'workspace_id'];
          },
          {
            foreignKeyName: 'project_milestone_tasks_task_id_workspace_id_fkey';
            columns: ['task_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'tasks';
            referencedColumns: ['id', 'workspace_id'];
          },
        ];
      };
      project_deliverables: {
        Row: {
          id: string;
          workspace_id: string;
          project_id: string;
          milestone_id: string | null;
          title: string;
          description: string;
          status: Database['public']['Enums']['deliverable_status'];
          /** The responsible member. */
          owner_id: string | null;
          due_date: string | null;
          /** An http(s) link without credentials. */
          delivery_url: string | null;
          /** Set by the database when the status becomes `delivered`. */
          delivered_at: string | null;
          archived_at: string | null;
          created_by: string | null;
          version: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          project_id: string;
          milestone_id?: string | null;
          title: string;
          description?: string;
          status?: Database['public']['Enums']['deliverable_status'];
          owner_id?: string | null;
          due_date?: string | null;
          delivery_url?: string | null;
          delivered_at?: string | null;
          archived_at?: string | null;
          created_by?: string | null;
          version?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          project_id?: string;
          milestone_id?: string | null;
          title?: string;
          description?: string;
          status?: Database['public']['Enums']['deliverable_status'];
          owner_id?: string | null;
          due_date?: string | null;
          delivery_url?: string | null;
          delivered_at?: string | null;
          archived_at?: string | null;
          created_by?: string | null;
          version?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'project_deliverables_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'project_deliverables_milestone_id_workspace_id_fkey';
            columns: ['milestone_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'project_milestones';
            referencedColumns: ['id', 'workspace_id'];
          },
          {
            foreignKeyName: 'project_deliverables_owner_id_fkey';
            columns: ['owner_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'project_deliverables_project_id_workspace_id_fkey';
            columns: ['project_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'projects';
            referencedColumns: ['id', 'workspace_id'];
          },
        ];
      };
      project_deliverable_tasks: {
        Row: {
          deliverable_id: string;
          task_id: string;
          workspace_id: string;
          created_at: string;
        };
        Insert: {
          deliverable_id: string;
          task_id: string;
          workspace_id: string;
          created_at?: string;
        };
        Update: {
          deliverable_id?: string;
          task_id?: string;
          workspace_id?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'project_deliverable_tasks_deliverable_id_workspace_id_fkey';
            columns: ['deliverable_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'project_deliverables';
            referencedColumns: ['id', 'workspace_id'];
          },
          {
            foreignKeyName: 'project_deliverable_tasks_task_id_workspace_id_fkey';
            columns: ['task_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'tasks';
            referencedColumns: ['id', 'workspace_id'];
          },
        ];
      };
      project_deliverable_items: {
        Row: {
          id: string;
          workspace_id: string;
          deliverable_id: string;
          title: string;
          done: boolean;
          position: number;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          deliverable_id: string;
          title: string;
          done?: boolean;
          position?: number;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          deliverable_id?: string;
          title?: string;
          done?: boolean;
          position?: number;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'project_deliverable_items_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'project_deliverable_items_deliverable_id_workspace_id_fkey';
            columns: ['deliverable_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'project_deliverables';
            referencedColumns: ['id', 'workspace_id'];
          },
        ];
      };
      project_resources: {
        Row: {
          id: string;
          workspace_id: string;
          project_id: string;
          title: string;
          /** An http(s) link without credentials. */
          url: string;
          kind: Database['public']['Enums']['project_resource_kind'];
          description: string;
          created_by: string | null;
          version: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          project_id: string;
          title: string;
          url: string;
          kind?: Database['public']['Enums']['project_resource_kind'];
          description?: string;
          created_by?: string | null;
          version?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          project_id?: string;
          title?: string;
          url?: string;
          kind?: Database['public']['Enums']['project_resource_kind'];
          description?: string;
          created_by?: string | null;
          version?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'project_resources_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'project_resources_project_id_workspace_id_fkey';
            columns: ['project_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'projects';
            referencedColumns: ['id', 'workspace_id'];
          },
        ];
      };
      project_activity: {
        /** Append-only; written by triggers and the report RPCs, never by clients. */
        Row: {
          id: string;
          workspace_id: string;
          project_id: string;
          actor_id: string | null;
          kind: ProjectActivityKind;
          /** The milestone, deliverable, resource, task, report or link (no foreign key). */
          subject_id: string | null;
          /** `{ title, from?, to?, kind?, expiresAt? }`: labels only, at most 2000 bytes. */
          payload: Json;
          created_at: string;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          project_id: string;
          actor_id?: string | null;
          kind: ProjectActivityKind;
          subject_id?: string | null;
          payload?: Json;
          created_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          project_id?: string;
          actor_id?: string | null;
          kind?: ProjectActivityKind;
          subject_id?: string | null;
          payload?: Json;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'project_activity_actor_id_fkey';
            columns: ['actor_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'project_activity_project_id_workspace_id_fkey';
            columns: ['project_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'projects';
            referencedColumns: ['id', 'workspace_id'];
          },
        ];
      };
      project_reports: {
        /** An approved client report: immutable, written only by `publish_project_report`. */
        Row: {
          id: string;
          workspace_id: string;
          project_id: string;
          title: string;
          /** The approved snapshot (format 1). */
          snapshot: Json;
          /** The approver. */
          created_by: string | null;
          /** When it was approved. */
          created_at: string;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          project_id: string;
          title: string;
          snapshot: Json;
          created_by?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          project_id?: string;
          title?: string;
          snapshot?: Json;
          created_by?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'project_reports_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'project_reports_project_id_workspace_id_fkey';
            columns: ['project_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'projects';
            referencedColumns: ['id', 'workspace_id'];
          },
        ];
      };
      project_report_links: {
        /** Share links; clients may read every column except `token_hash`. */
        Row: {
          id: string;
          workspace_id: string;
          report_id: string;
          token_hash: string;
          expires_at: string;
          revoked_at: string | null;
          revoked_by: string | null;
          created_by: string | null;
          created_at: string;
          last_viewed_at: string | null;
          view_count: number;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          report_id: string;
          token_hash: string;
          expires_at: string;
          revoked_at?: string | null;
          revoked_by?: string | null;
          created_by?: string | null;
          created_at?: string;
          last_viewed_at?: string | null;
          view_count?: number;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          report_id?: string;
          token_hash?: string;
          expires_at?: string;
          revoked_at?: string | null;
          revoked_by?: string | null;
          created_by?: string | null;
          created_at?: string;
          last_viewed_at?: string | null;
          view_count?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'project_report_links_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'project_report_links_report_id_workspace_id_fkey';
            columns: ['report_id', 'workspace_id'];
            isOneToOne: false;
            referencedRelation: 'project_reports';
            referencedColumns: ['id', 'workspace_id'];
          },
          {
            foreignKeyName: 'project_report_links_revoked_by_fkey';
            columns: ['revoked_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      integration_connections: {
        Row: {
          id: string;
          workspace_id: string;
          provider: 'slack' | 'google_calendar' | 'figma';
          user_id: string | null;
          status: 'active' | 'needs_reconnect' | 'disconnected';
          error_code: 'revoked' | 'refresh_failed' | 'missing_scope' | 'account_inactive' | 'unreadable' | null;
          account_label: string | null;
          external_id: string | null;
          connected_by: string | null;
          connected_at: string;
          last_success_at: string | null;
          updated_at: string;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          provider: 'slack' | 'google_calendar' | 'figma';
          user_id?: string | null;
          status?: 'active' | 'needs_reconnect' | 'disconnected';
          error_code?: 'revoked' | 'refresh_failed' | 'missing_scope' | 'account_inactive' | 'unreadable' | null;
          account_label?: string | null;
          external_id?: string | null;
          connected_by?: string | null;
          connected_at?: string;
          last_success_at?: string | null;
          updated_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          provider?: 'slack' | 'google_calendar' | 'figma';
          user_id?: string | null;
          status?: 'active' | 'needs_reconnect' | 'disconnected';
          error_code?: 'revoked' | 'refresh_failed' | 'missing_scope' | 'account_inactive' | 'unreadable' | null;
          account_label?: string | null;
          external_id?: string | null;
          connected_by?: string | null;
          connected_at?: string;
          last_success_at?: string | null;
          updated_at?: string;
        };
        Relationships: [
          { foreignKeyName: 'integration_connections_connected_by_fkey'; columns: ['connected_by']; isOneToOne: false; referencedRelation: 'users'; referencedColumns: ['id']; },
          { foreignKeyName: 'integration_connections_user_id_fkey'; columns: ['user_id']; isOneToOne: false; referencedRelation: 'profiles'; referencedColumns: ['id']; },
          { foreignKeyName: 'integration_connections_workspace_id_fkey'; columns: ['workspace_id']; isOneToOne: false; referencedRelation: 'workspaces'; referencedColumns: ['id']; },
        ];
      };
      webhook_endpoints: {
        Row: {
          id: string;
          workspace_id: string;
          project_id: string | null;
          name: string;
          url: string;
          events: string[];
          active: boolean;
          paused_reason: 'gone' | 'failing' | null;
          failure_count: number;
          last_success_at: string | null;
          last_failure_at: string | null;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          project_id?: string | null;
          name: string;
          url: string;
          events: string[];
          active?: boolean;
          paused_reason?: 'gone' | 'failing' | null;
          failure_count?: number;
          last_success_at?: string | null;
          last_failure_at?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          project_id?: string | null;
          name?: string;
          url?: string;
          events?: string[];
          active?: boolean;
          paused_reason?: 'gone' | 'failing' | null;
          failure_count?: number;
          last_success_at?: string | null;
          last_failure_at?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          { foreignKeyName: 'webhook_endpoints_created_by_fkey'; columns: ['created_by']; isOneToOne: false; referencedRelation: 'users'; referencedColumns: ['id']; },
          { foreignKeyName: 'webhook_endpoints_project_id_workspace_id_fkey'; columns: ['project_id', 'workspace_id']; isOneToOne: false; referencedRelation: 'projects'; referencedColumns: ['id', 'workspace_id']; },
          { foreignKeyName: 'webhook_endpoints_workspace_id_fkey'; columns: ['workspace_id']; isOneToOne: false; referencedRelation: 'workspaces'; referencedColumns: ['id']; },
        ];
      };
      slack_routes: {
        Row: {
          id: string;
          workspace_id: string;
          project_id: string | null;
          channel_id: string;
          channel_name: string;
          events: string[];
          active: boolean;
          error_code: 'channel_not_found' | 'not_in_channel' | 'is_archived' | 'restricted' | null;
          last_success_at: string | null;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          workspace_id: string;
          project_id?: string | null;
          channel_id: string;
          channel_name: string;
          events: string[];
          active?: boolean;
          error_code?: 'channel_not_found' | 'not_in_channel' | 'is_archived' | 'restricted' | null;
          last_success_at?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          project_id?: string | null;
          channel_id?: string;
          channel_name?: string;
          events?: string[];
          active?: boolean;
          error_code?: 'channel_not_found' | 'not_in_channel' | 'is_archived' | 'restricted' | null;
          last_success_at?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          { foreignKeyName: 'slack_routes_created_by_fkey'; columns: ['created_by']; isOneToOne: false; referencedRelation: 'users'; referencedColumns: ['id']; },
          { foreignKeyName: 'slack_routes_project_id_workspace_id_fkey'; columns: ['project_id', 'workspace_id']; isOneToOne: false; referencedRelation: 'projects'; referencedColumns: ['id', 'workspace_id']; },
          { foreignKeyName: 'slack_routes_workspace_id_fkey'; columns: ['workspace_id']; isOneToOne: false; referencedRelation: 'workspaces'; referencedColumns: ['id']; },
        ];
      };
      slack_links: {
        Row: {
          workspace_id: string;
          user_id: string;
          slack_user_id: string;
          kinds: string[];
          created_at: string;
          updated_at: string;
        };
        Insert: {
          workspace_id: string;
          user_id: string;
          slack_user_id: string;
          kinds?: string[];
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          workspace_id?: string;
          user_id?: string;
          slack_user_id?: string;
          kinds?: string[];
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          { foreignKeyName: 'slack_links_workspace_id_user_id_fkey'; columns: ['workspace_id', 'user_id']; isOneToOne: true; referencedRelation: 'workspace_members'; referencedColumns: ['workspace_id', 'user_id']; },
        ];
      };
      calendar_sync_settings: {
        Row: {
          workspace_id: string;
          user_id: string;
          tasks: 'none' | 'mine' | 'all';
          milestones: boolean;
          project_ids: string[] | null;
          updated_at: string;
        };
        Insert: {
          workspace_id: string;
          user_id?: string;
          tasks?: 'none' | 'mine' | 'all';
          milestones?: boolean;
          project_ids?: string[] | null;
          updated_at?: string;
        };
        Update: {
          workspace_id?: string;
          user_id?: string;
          tasks?: 'none' | 'mine' | 'all';
          milestones?: boolean;
          project_ids?: string[] | null;
          updated_at?: string;
        };
        Relationships: [
          { foreignKeyName: 'calendar_sync_settings_workspace_id_user_id_fkey'; columns: ['workspace_id', 'user_id']; isOneToOne: true; referencedRelation: 'workspace_members'; referencedColumns: ['workspace_id', 'user_id']; },
        ];
      };
      figma_files: {
        Row: {
          resource_id: string;
          workspace_id: string;
          file_key: string;
          name: string;
          editor_type: string | null;
          last_edited_at: string | null;
          status: 'ok' | 'unavailable';
          linked_by: string;
          fetched_at: string;
          next_refresh_at: string;
        };
        Insert: {
          resource_id: string;
          workspace_id: string;
          file_key: string;
          name: string;
          editor_type?: string | null;
          last_edited_at?: string | null;
          status?: 'ok' | 'unavailable';
          linked_by: string;
          fetched_at?: string;
          next_refresh_at?: string;
        };
        Update: {
          resource_id?: string;
          workspace_id?: string;
          file_key?: string;
          name?: string;
          editor_type?: string | null;
          last_edited_at?: string | null;
          status?: 'ok' | 'unavailable';
          linked_by?: string;
          fetched_at?: string;
          next_refresh_at?: string;
        };
        Relationships: [
          { foreignKeyName: 'figma_files_linked_by_fkey'; columns: ['linked_by']; isOneToOne: false; referencedRelation: 'profiles'; referencedColumns: ['id']; },
          { foreignKeyName: 'figma_files_resource_id_workspace_id_fkey'; columns: ['resource_id', 'workspace_id']; isOneToOne: false; referencedRelation: 'project_resources'; referencedColumns: ['id', 'workspace_id']; },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      claim_automation_jobs: { Args: { p_limit?: number }; Returns: Json; };
      finish_automation_job: { Args: { p_id: string; p_token: string; p_summary?: Json | null }; Returns: string; };
      fail_automation_job: { Args: { p_id: string; p_token: string; p_code: string }; Returns: undefined; };
      authorize_automation_worker: { Args: { p_credential: string }; Returns: boolean; };
      plan_automation_jobs: { Args: { p_limit?: number }; Returns: number; };
      automation_outcomes: { Args: { p_workspace_id: string }; Returns: Json; };
      accept_invitation: {
        Args: { p_token: string };
        Returns: string;
      };
      analytics_time_summary: {
        /**
         * Days are local calendar days in `p_time_zone` (an IANA name). `p_from` null starts at the
         * first entry in scope. Set at most one of `p_project_id` / `p_unattributed`.
         */
        Args: {
          p_workspace_id: string;
          /** Last local day, inclusive (`YYYY-MM-DD`). */
          p_to: string;
          p_time_zone: string;
          p_from?: string | null;
          p_bucket?: 'day' | 'week' | 'month' | null;
          /** Null: everyone whose time the caller can read. */
          p_user_ids?: string[] | null;
          p_project_id?: string | null;
          /** Only time with no project and no task. */
          p_unattributed?: boolean | null;
          p_application_id?: string | null;
        };
        /** Exactly one `total` row first, then period, member, project, task, application rows. */
        Returns: {
          dimension: 'total' | 'period' | 'member' | 'project' | 'task' | 'application';
          bucket_start: string | null;
          user_id: string | null;
          application_id: string | null;
          application_name: string | null;
          project_id: string | null;
          task_id: string | null;
          /** Project rows only: true for the no-project, no-task row. */
          unattributed: boolean | null;
          active_ms: number;
          idle_ms: number;
          entry_count: number;
          /** Total row only (0 elsewhere): time recorded twice and counted once. */
          overlap_ms: number;
          /** Total row only: whether teammates' time is included. */
          teammates_visible: boolean | null;
        }[];
      };
      create_invitation: {
        Args: {
          p_workspace_id: string;
          p_email: string;
          p_role?: Database['public']['Enums']['workspace_role'];
        };
        Returns: {
          invitation_id: string;
          token: string;
          expires_at: string;
        }[];
      };
      create_workspace: {
        Args: { p_name: string };
        Returns: {
          id: string;
          name: string;
          time_entry_visibility: Database['public']['Enums']['time_entry_visibility'];
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        SetofOptions: {
          from: '*';
          to: 'workspaces';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      enter_invitation_code: {
        Args: { p_code: string };
        Returns: undefined;
      };
      join_workspace: {
        Args: never;
        /** Null: the code entered last is wrong, expired, cancelled or was guessed at too often. */
        Returns: string | null;
      };
      my_workspaces: {
        Args: never;
        Returns: {
          workspace_id: string;
          name: string;
          role: Database['public']['Enums']['workspace_role'];
          time_entry_visibility: Database['public']['Enums']['time_entry_visibility'];
          joined_at: string;
        }[];
      };
      remove_member: {
        Args: { p_workspace_id: string; p_user_id: string };
        Returns: undefined;
      };
      revoke_invitation: {
        Args: { p_invitation_id: string };
        Returns: undefined;
      };
      set_member_role: {
        Args: {
          p_workspace_id: string;
          p_user_id: string;
          p_role: Database['public']['Enums']['workspace_role'];
        };
        Returns: undefined;
      };
      set_time_entry_attribution: {
        /** Omit both to clear the attribution. A task decides its project. At most 1000 ids. */
        Args: { p_entry_ids: string[]; p_project_id?: string | null; p_task_id?: string | null };
        /** The number of the caller's entries changed. */
        Returns: number;
      };
      set_time_entry_visibility: {
        Args: {
          p_workspace_id: string;
          p_visibility: Database['public']['Enums']['time_entry_visibility'];
        };
        Returns: undefined;
      };
      sync_time_entries: {
        /** `p_entries` is a JSON array of `SyncTimeEntryPayload` (at most 500 per call). */
        Args: { p_workspace_id: string; p_entries: Json };
        Returns: {
          /** Null only when the entry had no usable `id` (it is then `rejected`). */
          entry_id: string | null;
          status: 'synced' | 'rejected';
          /** `'already present'` for an idempotent retry, the SQL error for a rejection, else null. */
          detail: string | null;
        }[];
      };
      set_live_activity: {
        /** `p_interval` is `{ entryId, applicationId, applicationName, kind, startedAt }`, or null when nothing is being recorded. */
        Args: { p_workspace_id: string; p_device_id: string; p_interval: Json; p_uploaded: boolean };
        Returns: undefined;
      };
      reorder_project_milestones: {
        /** `p_milestone_ids` lists exactly the project's active milestones, in the new order. */
        Args: { p_project_id: string; p_milestone_ids: string[] };
        Returns: undefined;
      };
      preview_project_report: {
        /** `p_options`: `ProjectReportOptions`. Returns the snapshot publishing would store. */
        Args: { p_project_id: string; p_options: Json };
        Returns: Json;
      };
      publish_project_report: {
        /**
         * `p_expected` is the previewed snapshot; a different rebuild is refused (40001).
         * `p_report_id` is chosen by the client once per approved preview: repeating the call
         * after a lost response returns the same report instead of publishing it twice.
         */
        Args: { p_project_id: string; p_options: Json; p_expected: Json; p_report_id: string };
        /** The report's id (`p_report_id`). */
        Returns: string;
      };
      create_project_report_link: {
        /** `p_expires_at` within 90 days. The token is returned once and never stored. */
        Args: { p_report_id: string; p_expires_at: string };
        Returns: {
          link_id: string;
          token: string;
          expires_at: string;
        }[];
      };
      revoke_project_report_link: {
        Args: { p_link_id: string };
        Returns: undefined;
      };
      read_shared_project_report: {
        /** Callable by anon. Null for an unknown, malformed, expired or revoked token. */
        Args: { p_token: string };
        Returns: Json;
      };
      integration_delivery_history: {
        Args: { p_endpoint_id?: string | null; p_route_id?: string | null };
        Returns: Json;
      };
      resend_webhook_delivery: {
        Args: { p_delivery_id: string };
        Returns: undefined;
      };
      begin_integration_authorization: {
        Args: { p_user: string; p_workspace: string; p_purpose: string; p_state_hash: string; p_secret: string };
        Returns: undefined;
      };
      take_integration_authorization: {
        Args: { p_user: string; p_state_hash: string };
        Returns: Json;
      };
      save_integration_connection: {
        Args: { p_user: string; p_workspace: string; p_provider: string; p_secret: string; p_scopes: string; p_expires_at?: string | null; p_external_id?: string | null; p_label?: string | null };
        Returns: string;
      };
      link_slack_member: {
        Args: { p_user: string; p_workspace: string; p_slack_user: string; p_team: string };
        Returns: undefined;
      };
      find_integration_connection: {
        Args: { p_user: string; p_workspace: string; p_provider: string };
        Returns: string;
      };
      disconnect_integration: {
        Args: { p_user: string; p_workspace: string; p_provider: string };
        Returns: undefined;
      };
      read_integration_token: {
        Args: { p_connection: string; p_refresh?: boolean };
        Returns: Json;
      };
      store_integration_token: {
        Args: { p_connection: string; p_claim: string; p_secret: string; p_expires_at?: string | null };
        Returns: boolean;
      };
      fail_integration_connection: {
        Args: { p_connection: string; p_secret: string; p_code: string };
        Returns: boolean;
      };
      reseal_integration_secret: {
        Args: { p_kind: string; p_id: string; p_old: string; p_new: string };
        Returns: boolean;
      };
      claim_integration_revocations: {
        Args: { p_limit?: number };
        Returns: Json;
      };
      finish_integration_revocation: {
        Args: { p_id: string };
        Returns: undefined;
      };
      create_webhook_endpoint: {
        Args: { p_user: string; p_workspace: string; p_id: string; p_name: string; p_url: string; p_events: string[]; p_project?: string | null; p_secret: string };
        Returns: undefined;
      };
      rotate_webhook_secret: {
        Args: { p_user: string; p_endpoint: string; p_secret: string };
        Returns: undefined;
      };
      queue_webhook_test: {
        Args: { p_user: string; p_endpoint: string };
        Returns: string;
      };
      claim_webhook_deliveries: {
        Args: { p_limit?: number; p_only?: string | null };
        Returns: Json;
      };
      claim_slack_deliveries: {
        Args: { p_limit?: number };
        Returns: Json;
      };
      finish_integration_delivery: {
        Args: { p_id: string; p_token: string; p_outcome: string; p_status?: number | null; p_error?: string | null; p_retry_after?: number | null };
        Returns: string;
      };
      pause_slack_route: {
        Args: { p_route: string; p_code: string };
        Returns: undefined;
      };
      find_slack_route: {
        Args: { p_user: string; p_route: string };
        Returns: Json;
      };
      claim_calendar_syncs: {
        Args: { p_limit?: number };
        Returns: Json;
      };
      calendar_sync_plan: {
        Args: { p_connection: string; p_token: string; p_limit?: number };
        Returns: Json;
      };
      record_calendar_event: {
        Args: { p_connection: string; p_token: string; p_kind: string; p_id: string; p_generation: number; p_hash?: string | null; p_refused?: boolean };
        Returns: undefined;
      };
      set_sync_calendar: {
        Args: { p_connection: string; p_token: string; p_calendar?: string | null };
        Returns: undefined;
      };
      finish_calendar_sync: {
        Args: { p_connection: string; p_token: string; p_error?: string | null; p_retry_after?: number | null; p_more?: boolean };
        Returns: undefined;
      };
      find_figma_resource: {
        Args: { p_user: string; p_resource: string };
        Returns: Json;
      };
      save_figma_file: {
        Args: { p_resource: string; p_connection: string; p_url: string; p_key: string; p_name: string; p_editor?: string | null; p_edited?: string | null };
        Returns: boolean;
      };
      mark_figma_file_unavailable: {
        Args: { p_resource: string; p_connection: string; p_url: string };
        Returns: undefined;
      };
      claim_figma_refreshes: {
        Args: { p_limit?: number };
        Returns: Json;
      };
      purge_integrations: {
        Args: never;
        Returns: undefined;
      };
    };
    Enums: {
      workspace_role: 'owner' | 'admin' | 'member';
      membership_status: 'active' | 'removed';
      time_entry_visibility: 'private' | 'admins';
      project_status: 'planning' | 'active' | 'on_hold' | 'completed' | 'archived';
      task_status: 'inbox' | 'todo' | 'in_progress' | 'in_review' | 'done' | 'archived';
      task_priority: 'low' | 'normal' | 'high' | 'urgent';
      note_visibility: 'private' | 'workspace';
      milestone_status: 'planned' | 'in_progress' | 'completed';
      deliverable_status: 'planned' | 'in_progress' | 'internal_review' | 'ready_for_delivery' | 'delivered';
      project_resource_kind: 'figma' | 'framer' | 'google_drive' | 'github' | 'reference' | 'other';
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

/** `time_entries.end_reason`: why the desktop closed the interval (docs/architecture.md §4). */
export type TimeEntryEndReason =
  | 'appSwitch'
  | 'becameIdle'
  | 'inputResumed'
  | 'untracked'
  | 'sessionAway'
  | 'paused'
  | 'disabled'
  | 'timeGap'
  | 'clockChange'
  | 'shutdown'
  | 'recovered'
  | 'settingsChanged';

/** `project_activity.kind`: the project events the feed records (migration 15). */
export type ProjectActivityKind =
  | 'project_status_changed'
  | 'task_completed'
  | 'milestone_created'
  | 'milestone_status_changed'
  | 'milestone_rescheduled'
  | 'milestone_archived'
  | 'milestone_restored'
  | 'deliverable_created'
  | 'deliverable_status_changed'
  | 'deliverable_rescheduled'
  | 'deliverable_archived'
  | 'deliverable_restored'
  | 'resource_added'
  | 'resource_removed'
  | 'report_published'
  | 'report_link_created'
  | 'report_link_revoked';

type PublicSchema = Database['public'];

/** Row type of a table: `Tables<'tasks'>`. */
export type Tables<T extends keyof PublicSchema['Tables']> = PublicSchema['Tables'][T]['Row'];
/** Insert type of a table: `TablesInsert<'tasks'>`. */
export type TablesInsert<T extends keyof PublicSchema['Tables']> = PublicSchema['Tables'][T]['Insert'];
/** Update type of a table: `TablesUpdate<'tasks'>`. */
export type TablesUpdate<T extends keyof PublicSchema['Tables']> = PublicSchema['Tables'][T]['Update'];
/** A Postgres enum: `Enums<'workspace_role'>`. */
export type Enums<T extends keyof PublicSchema['Enums']> = PublicSchema['Enums'][T];
/** Arguments of an RPC: `FunctionArgs<'create_workspace'>`. */
export type FunctionArgs<T extends keyof PublicSchema['Functions']> = PublicSchema['Functions'][T]['Args'];
/** Result of an RPC: `FunctionReturns<'my_workspaces'>`. */
export type FunctionReturns<T extends keyof PublicSchema['Functions']> = PublicSchema['Functions'][T]['Returns'];
